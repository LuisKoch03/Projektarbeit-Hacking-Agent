"""Desktop entry point for the Hacking Agent frontend."""

from dataclasses import dataclass, field
from pathlib import Path
import shutil
import subprocess
from threading import Lock
from uuid import uuid4

import webview

from .config import Settings
from .llm import create_agent
from .tool_activity import is_tool_active


FRONTEND_FILE = Path(__file__).resolve().parent / "frontend" / "index.html"
PROJECT_ROOT = Path(__file__).resolve().parents[2]
COMPOSE_FILE = PROJECT_ROOT / "compose.yaml"
NO_WINDOW_CREATION_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


@dataclass
class ChatSession:
    """One independent conversation."""

    id: str
    title: str = "Neuer Chat"
    messages: list[object] = field(default_factory=list)
    display_messages: list[dict[str, str]] = field(default_factory=list)


class DesktopApi:
    """Python API exposed to the JavaScript frontend."""

    def __init__(self) -> None:
        self._agent = None
        self._chats: dict[str, ChatSession] = {}
        self._chat_order: list[str] = []
        self._lock = Lock()

        self._create_chat()

    def ping(self) -> dict[str, object]:
        return {
            "ok": True,
            "message": "Python-Verbindung erfolgreich hergestellt.",
        }

    def get_tool_statuses(self) -> dict[str, object]:
        """Return whether each Docker-backed tool is currently running."""
        statuses = {
            "nmap": False,
            "zap": is_tool_active("zap"),
            "hashcat": False,
        }

        docker = shutil.which("docker")
        if docker is None:
            return {
                "docker_available": False,
                "tools": statuses,
                "error": "Docker wurde nicht gefunden.",
            }

        if not COMPOSE_FILE.is_file():
            return {
                "docker_available": False,
                "tools": statuses,
                "error": f"Compose-Datei nicht gefunden: {COMPOSE_FILE}",
            }

        try:
            result = subprocess.run(
                [
                    docker,
                    "compose",
                    "-f",
                    str(COMPOSE_FILE),
                    "ps",
                    "--services",
                    "--status",
                    "running",
                ],
                cwd=PROJECT_ROOT,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=5,
                shell=False,
                creationflags=NO_WINDOW_CREATION_FLAGS,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            return {
                "docker_available": False,
                "tools": statuses,
                "error": f"Docker-Status konnte nicht gelesen werden: {error}",
            }

        if result.returncode != 0:
            return {
                "docker_available": False,
                "tools": statuses,
                "error": result.stderr.strip() or "Docker ist nicht erreichbar.",
            }

        running_services = {
            service.strip()
            for service in result.stdout.splitlines()
            if service.strip()
        }

        for tool_name in ("nmap", "hashcat"):
            statuses[tool_name] = tool_name in running_services

        return {
            "docker_available": True,
            "tools": statuses,
            "error": "",
        }

    def _get_agent(self):
        if self._agent is None:
            settings = Settings.from_env()
            self._agent = create_agent(settings)

        return self._agent

    def _create_chat(self) -> ChatSession:
        chat = ChatSession(id=uuid4().hex)
        self._chats[chat.id] = chat

        # Der neueste Chat steht immer ganz oben.
        self._chat_order.insert(0, chat.id)

        return chat

    def _create_title(self, message: str) -> str:
        words = message.split()[:6]
        title = " ".join(words)

        if len(title) > 42:
            return f"{title[:39]}…"

        return title or "Neuer Chat"

    def _chat_summary(self, chat: ChatSession) -> dict[str, object]:
        return {
            "id": chat.id,
            "title": chat.title,
            "message_count": len(chat.display_messages),
        }

    def get_chats(self) -> list[dict[str, object]]:
        """Return all chats, newest first."""
        with self._lock:
            return [
                self._chat_summary(self._chats[chat_id])
                for chat_id in self._chat_order
            ]

    def get_chat(self, chat_id: str) -> dict[str, object]:
        """Return one chat and its visible messages."""
        with self._lock:
            chat = self._chats.get(chat_id)

            if chat is None:
                raise ValueError("Der ausgewählte Chat existiert nicht.")

            return {
                "id": chat.id,
                "title": chat.title,
                "messages": [
                    dict(message)
                    for message in chat.display_messages
                ],
            }

    def new_chat(self) -> dict[str, object]:
        """Create a new chat without deleting older chats."""
        with self._lock:
            chat = self._create_chat()
            return self._chat_summary(chat)

    def send_message(
        self,
        chat_id: str,
        message: str,
    ) -> dict[str, object]:
        """Send a message inside one specific chat."""
        if not isinstance(message, str):
            raise TypeError("Die Nachricht muss Text enthalten.")

        message = message.strip()
        if not message:
            raise ValueError("Die Nachricht darf nicht leer sein.")

        with self._lock:
            chat = self._chats.get(chat_id)

            if chat is None:
                raise ValueError("Der ausgewählte Chat existiert nicht.")

            pending_messages = [
                *chat.messages,
                {
                    "role": "user",
                    "content": message,
                },
            ]

            agent = self._get_agent()
            result = agent.invoke({"messages": pending_messages})

            result_messages = result.get("messages", [])
            if not result_messages:
                raise RuntimeError("Das Sprachmodell hat keine Antwort geliefert.")

            response = result_messages[-1]
            content = response.content

            if not isinstance(content, str):
                content = str(content)

            # LangChain-Verlauf dieses Chats speichern.
            chat.messages = list(result_messages)

            # Vereinfachte Nachrichten für das Frontend speichern.
            chat.display_messages.append({
                "role": "user",
                "content": message,
            })
            chat.display_messages.append({
                "role": "assistant",
                "content": content,
            })

            if chat.title == "Neuer Chat":
                chat.title = self._create_title(message)

            return {
                "chat_id": chat.id,
                "title": chat.title,
                "content": content,
            }


def main() -> None:
    if not FRONTEND_FILE.is_file():
        raise FileNotFoundError(f"Frontend nicht gefunden: {FRONTEND_FILE}")

    api = DesktopApi()

    webview.create_window(
        title="Hacking Agent",
        url=FRONTEND_FILE.as_uri(),
        js_api=api,
        width=1280,
        height=820,
        min_size=(900, 620),
    )

    webview.start(debug=False)


if __name__ == "__main__":
    main()
