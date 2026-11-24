"use strict";

const elements = {
    body: document.body,
    chatForm: document.querySelector("#chat-form"),
    conversation: document.querySelector("#conversation"),
    messageInput: document.querySelector("#message"),
    newChatButton: document.querySelector("#new-chat-button"),
    viewContext: document.querySelector("#view-context"),
    viewTitle: document.querySelector("#view-title"),
    autoTitleBadge: document.querySelector("#auto-title-badge"),
    settingsForm: document.querySelector("#settings-form"),
    installModelButton: document.querySelector("#install-model-button"),
    modelNameInput: document.querySelector("#model-name"),
    localModelSelect: document.querySelector("#local-model"),
    toast: document.querySelector("#toast"),
    chatList: document.querySelector("#chat-list"),
    toolsToggle: document.querySelector("#tools-toggle"),
    toolList: document.querySelector("#tool-list"),
    toolsCounter: document.querySelector("#tools-counter"),
};

let activeChatId = null;
let chatSummaries = [];
let toolStatusRefreshRunning = false;
let toolStatusTimer = null;

function hasPythonBridge() {
    return Boolean(window.pywebview?.api);
}

async function callBackend(method, ...argumentsList) {
    if (!hasPythonBridge()) {
        throw new Error(
            "Python-Backend nicht verbunden. Starte die Desktop-Anwendung.",
        );
    }

    if (typeof window.pywebview.api[method] !== "function") {
        throw new Error(`Python-Methode „${method}“ ist nicht verfügbar.`);
    }

    return window.pywebview.api[method](...argumentsList);
}

function requirePythonBridge() {
    if (hasPythonBridge()) {
        return true;
    }

    showToast(
        "Python-Backend nicht verbunden. Starte die Desktop-Anwendung.",
        "error",
    );
    return false;
}

function showToast(message, variant = "default") {
    elements.toast.textContent = message;
    elements.toast.dataset.variant = variant;
    elements.toast.classList.add("visible");

    window.clearTimeout(showToast.timeoutId);
    showToast.timeoutId = window.setTimeout(() => {
        elements.toast.classList.remove("visible");
    }, 3200);
}

function setToolsExpanded(expanded) {
    elements.body.classList.toggle("tools-expanded", expanded);
    elements.toolsToggle.setAttribute("aria-expanded", String(expanded));
}

function toggleTools() {
    const expanded = elements.toolsToggle.getAttribute("aria-expanded") === "true";
    setToolsExpanded(!expanded);

    if (!expanded) {
        refreshToolStatuses();
    }
}

function updateToolStatus(toolName, active) {
    document
        .querySelectorAll(`[data-tool-status="${toolName}"]`)
        .forEach((status) => {
            status.classList.toggle("active", active);
            status.classList.toggle("inactive", !active);
            status.textContent = active ? "Aktiv" : "Inaktiv";
        });
}

async function refreshToolStatuses() {
    if (!hasPythonBridge() || toolStatusRefreshRunning) {
        return;
    }

    toolStatusRefreshRunning = true;

    try {
        const result = await callBackend("get_tool_statuses");
        let activeCount = 0;

        for (const [toolName, active] of Object.entries(result.tools)) {
            updateToolStatus(toolName, active);
            if (active) {
                activeCount += 1;
            }
        }

        elements.toolsCounter.textContent = `${activeCount} / 3 aktiv`;
        elements.toolsCounter.title = result.docker_available
            ? "Docker ist erreichbar."
            : result.error;
    } catch (error) {
        for (const toolName of ["nmap", "zap", "hashcat"]) {
            updateToolStatus(toolName, false);
        }
        elements.toolsCounter.textContent = "0 / 3 aktiv";
        elements.toolsCounter.title = error.message;
    } finally {
        toolStatusRefreshRunning = false;
    }
}

function startToolStatusPolling() {
    refreshToolStatuses();
    window.clearInterval(toolStatusTimer);
    toolStatusTimer = window.setInterval(refreshToolStatuses, 2000);
}

function createMessage(role, content, options = {}) {
    const row = document.createElement("div");
    row.className = `message-row ${role === "user" ? "user-message" : "agent-message"}`;
    row.dataset.generatedMessage = "true";

    const avatar = document.createElement("div");
    avatar.className = `avatar ${role === "user" ? "user-avatar" : "agent-avatar"}`;
    avatar.setAttribute("aria-label", role === "user" ? "Benutzer" : "Hacking Agent");
    avatar.textContent = role === "user" ? "DU" : ">_";

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.textContent = content;

    if (options.typing) {
        bubble.classList.add("typing-bubble");
        bubble.textContent = "";
        for (let index = 0; index < 3; index += 1) {
            bubble.append(document.createElement("span"));
        }
        row.dataset.typingMessage = "true";
    }

    if (role === "user") {
        row.append(bubble, avatar);
        return row;
    }

    const messageContent = document.createElement("div");
    messageContent.className = "message-content";

    const meta = document.createElement("div");
    meta.className = "message-meta";

    const author = document.createElement("strong");
    author.textContent = "Hacking Agent";
    const timestamp = document.createElement("span");
    timestamp.textContent = "Gerade eben";
    meta.append(author, timestamp);

    messageContent.append(meta, bubble);
    row.append(avatar, messageContent);
    return row;
}

function createAutomaticTitle(message) {
    const words = message.trim().split(/\s+/).slice(0, 6);
    const title = words.join(" ");
    return title.length > 42 ? `${title.slice(0, 39)}…` : title;
}

function setChatState(state, title = "Neuer Chat") {
    elements.body.dataset.chatState = state;
    elements.viewContext.textContent = "Aktive Sitzung";
    elements.viewTitle.textContent = title;
    elements.autoTitleBadge.classList.remove("hidden");
}

function clearGeneratedMessages() {
    document
        .querySelectorAll("[data-generated-message]")
        .forEach((message) => message.remove());
}

function renderChatList() {
    elements.chatList.replaceChildren();

    for (const chat of chatSummaries) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "chat-entry";
        button.dataset.chatId = chat.id;

        if (chat.id === activeChatId) {
            button.classList.add("current");
        }

        const dot = document.createElement("span");
        dot.className = "chat-status-dot";
        dot.setAttribute("aria-hidden", "true");

        const title = document.createElement("span");
        title.className = "chat-entry-title";
        title.textContent = chat.title;

        const date = document.createElement("span");
        date.className = "chat-entry-date";
        date.textContent = chat.id === activeChatId ? "Jetzt" : "Heute";

        button.append(dot, title, date);

        button.addEventListener("click", () => {
            openChat(chat.id);
        });

        elements.chatList.append(button);
    }
}


async function reloadChatList() {
    chatSummaries = await callBackend("get_chats");
    renderChatList();
}


async function openChat(chatId) {
    try {
        const chat = await callBackend("get_chat", chatId);

        activeChatId = chat.id;
        clearGeneratedMessages();

        document
            .querySelectorAll("[data-sample-message]")
            .forEach((message) => message.remove());

        for (const message of chat.messages) {
            elements.conversation.append(
                createMessage(message.role, message.content),
            );
        }

        const state = chat.messages.length > 0 ? "active" : "new";
        setChatState(state, chat.title);

        window.location.hash = "chat";
        renderChatList();
        elements.messageInput.focus();
    } catch (error) {
        showToast(
            `Chat konnte nicht geöffnet werden: ${error.message}`,
            "error",
        );
    }
}


async function loadInitialChat() {
    await reloadChatList();

    if (chatSummaries.length === 0) {
        return;
    }

    await openChat(chatSummaries[0].id);
}

async function startNewChat() {
    if (!requirePythonBridge()) {
        return;
    }

    try {
        const newChat = await callBackend("new_chat");

        activeChatId = newChat.id;

        await reloadChatList();
        await openChat(newChat.id);
    } catch (error) {
        showToast(
            `Neuer Chat konnte nicht gestartet werden: ${error.message}`,
            "error",
        );
    }
}

function renderRoute() {
    const hash = window.location.hash || "#chat";
    const route = hash.slice(1);

    if (route === "settings") {
        elements.viewContext.textContent = "Konfiguration";
        elements.viewTitle.textContent = "Einstellungen";
        elements.autoTitleBadge.classList.add("hidden");
        return;
    }

    if (route === "project") {
        elements.viewContext.textContent = "Arbeitsbereich";
        elements.viewTitle.textContent = "Projektbeschreibung";
        elements.autoTitleBadge.classList.add("hidden");
        return;
    }

    if (route === "tools" || route.startsWith("tools-")) {
        elements.viewContext.textContent = "Arbeitsbereich";
        elements.viewTitle.textContent = "Werkzeuge";
        elements.autoTitleBadge.classList.add("hidden");
        return;
    }

    const currentChat = chatSummaries.find(
        (chat) => chat.id === activeChatId,
    );

    if (currentChat) {
        const state = currentChat.message_count > 0 ? "active" : "new";
        setChatState(state, currentChat.title);
    }
}

async function handleChatSubmit(event) {
    event.preventDefault();
    const message = elements.messageInput.value.trim();

    if (!message) {
        return;
    }

    if (!requirePythonBridge()) {
        return;
    }

    document.querySelectorAll("[data-sample-message]").forEach((item) => item.remove());

    if (!activeChatId) {
        showToast("Es ist kein Chat ausgewählt.", "error");
        return;
    }

    elements.conversation.append(createMessage("user", message));
    elements.messageInput.value = "";
    elements.messageInput.disabled = true;

    const typingMessage = createMessage("assistant", "", { typing: true });
    elements.conversation.append(typingMessage);
    typingMessage.scrollIntoView({ behavior: "smooth", block: "end" });

    try {
        const response = await callBackend(
            "send_message",
            activeChatId,
            message,
        );

        typingMessage.remove();

        elements.conversation.append(
            createMessage("assistant", response.content),
        );

        setChatState("active", response.title);

        const summary = chatSummaries.find(
            (chat) => chat.id === response.chat_id,
        );

        if (summary) {
            summary.title = response.title;
            summary.message_count += 2;
        }

        renderChatList();
    } catch (error) {
        typingMessage.remove();
        showToast(
            `Nachricht fehlgeschlagen: ${error.message}`,
            "error",
        );
    } finally {
        elements.messageInput.disabled = false;
        elements.messageInput.focus();
    }
}

async function handleSettingsSubmit(event) {
    event.preventDefault();
    if (!requirePythonBridge()) {
        return;
    }

    const data = new FormData(elements.settingsForm);
    const settings = {
        language: data.get("language"),
        provider: data.get("provider"),
        localModel: data.get("local-model"),
        baseUrl: data.get("base-url"),
        apiModel: data.get("api-model"),
        apiKey: data.get("api-key"),
    };

    try {
        await callBackend("save_settings", settings);
        showToast("Einstellungen gespeichert.", "success");
    } catch (error) {
        showToast(`Speichern fehlgeschlagen: ${error.message}`, "error");
    }
}

async function handleInstallModel() {
    const modelName = elements.modelNameInput.value.trim();
    if (!modelName) {
        showToast("Bitte zuerst einen Ollama-Modellnamen eingeben.", "error");
        elements.modelNameInput.focus();
        return;
    }

    if (!requirePythonBridge()) {
        return;
    }

    elements.installModelButton.disabled = true;
    elements.installModelButton.textContent = "Installiert …";

    try {
        const result = await callBackend("install_model", modelName);
        const existingOption = [...elements.localModelSelect.options].find(
            (option) => option.value === result.model,
        );

        if (!existingOption) {
            const option = new Option(result.model, result.model, true, true);
            elements.localModelSelect.add(option);
        } else {
            elements.localModelSelect.value = result.model;
        }

        elements.modelNameInput.value = "";
        showToast(`${result.model} wurde installiert.`, "success");
    } catch (error) {
        showToast(`Installation fehlgeschlagen: ${error.message}`, "error");
    } finally {
        elements.installModelButton.disabled = false;
        elements.installModelButton.textContent = "Installieren";
    }
}

elements.newChatButton.addEventListener("click", startNewChat);
elements.toolsToggle.addEventListener("click", toggleTools);
elements.chatForm.addEventListener("submit", handleChatSubmit);
elements.messageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        elements.chatForm.requestSubmit();
    }
});
elements.settingsForm.addEventListener("submit", handleSettingsSubmit);
elements.installModelButton.addEventListener("click", handleInstallModel);
window.addEventListener("hashchange", renderRoute);
window.addEventListener("pywebviewready", async () => {
    try {
        const result = await callBackend("ping");
        showToast(result.message, "success");

        await loadInitialChat();
        startToolStatusPolling();
    } catch (error) {
        showToast(
            `Verbindungstest fehlgeschlagen: ${error.message}`,
            "error",
        );
    }
});

renderRoute();
