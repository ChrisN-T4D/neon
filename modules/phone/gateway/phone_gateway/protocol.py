from __future__ import annotations

import json
from enum import StrEnum
from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, Field, model_validator

MAX_FRAME_BYTES = 262144


class ProtocolError(ValueError):
    pass


class ErrorCode(StrEnum):
    UNKNOWN_TOOL = "unknown_tool"
    BAD_ARGS = "bad_args"
    PERMISSION_MISSING = "permission_missing"
    DENIED = "denied"
    LOCKED = "locked"
    TIMEOUT = "timeout"
    BUSY = "busy"
    UNSUPPORTED = "unsupported"
    INTERNAL = "internal"
    OFFLINE = "offline"


class BaseMessage(BaseModel):
    v: Literal[1] = 1
    type: str

    # Additive fields must not break older peers (PROTOCOL.md section 8), so unknown fields are ignored.
    model_config = {"extra": "ignore"}


# Gateway -> device
class Challenge(BaseMessage):
    type: Literal["challenge"] = "challenge"
    nonce: str


class Call(BaseMessage):
    type: Literal["call"] = "call"
    id: str
    tool: str
    args: dict[str, Any]
    tier: Literal["auto", "confirm"]
    deadline_ms: int = 15000
    agent: str
    summary: str


class Ready(BaseMessage):
    """Sent once after a successful hello so the app knows it is authenticated (additive, no version bump)."""

    type: Literal["ready"] = "ready"
    t: int


class Ping(BaseMessage):
    type: Literal["ping"] = "ping"
    t: int


class Transcript(BaseMessage):
    """What the gateway heard for an `audio` turn (empty text = nothing recognised)."""

    type: Literal["transcript"] = "transcript"
    id: str
    text: str = ""
    error: str | None = None


class EndOfSpeech(BaseMessage):
    """Semantic end-of-speech detected while streaming audio (additive, no version bump): tells the phone it can stop recording early."""

    type: Literal["end_of_speech"] = "end_of_speech"
    id: str


class Speech(BaseMessage):
    """A piece of the spoken answer: 16-bit mono PCM at `rate`, base64. `done` closes the audio; `error` means the voice failed and the
    app should read the answer text itself."""

    type: Literal["speech"] = "speech"
    id: str
    seq: int = 0
    rate: int = 24000
    data: str = ""
    done: bool = False
    error: str | None = None


class Answer(BaseMessage):
    """Streamed reply to an `ask` (additive, no version bump). `route` is sent on the first chunk and on done."""

    type: Literal["answer"] = "answer"
    id: str
    text: str = ""
    route: str | None = None
    done: bool = False
    error: str | None = None


class Bye(BaseMessage):
    type: Literal["bye"] = "bye"
    reason: str


# The shell's approval cards on the phone (additive, no version bump). `askId` is the shell's card id; the phone never invents one.
ASK_ID = r"^[A-Za-z0-9._:-]{1,120}$"
APPROVAL_MODES = ("quick", "details")


class Approval(BaseMessage):
    """An approval card to show as a notification. `quick`: Approve and Deny buttons on the notification. `details`: Open details and Deny;
    Approve is only on the card the notification opens. `expires_ms` is the time left (not a clock time) before the card is denied."""

    type: Literal["approval"] = "approval"
    askId: str = Field(pattern=ASK_ID)
    question: str = Field(min_length=1, max_length=400)
    details: list[Annotated[str, Field(max_length=500)]] = Field(default_factory=list, max_length=10)
    reason: str | None = Field(default=None, max_length=300)
    mode: Literal["quick", "details"]
    expires_ms: int = Field(ge=1000, le=3_600_000)


class ApprovalCancel(BaseMessage):
    """The card was answered somewhere (or expired): take the notification and any open card down."""

    type: Literal["approval_cancel"] = "approval_cancel"
    askId: str = Field(pattern=ASK_ID)


class DecisionResult(BaseMessage):
    """What happened to a `decision` the phone sent, so the phone can say so if the answer did not go through."""

    type: Literal["decision_result"] = "decision_result"
    askId: str
    ok: bool
    outcome: str | None = None   # done / denied / error / expired when ok
    error: str | None = None     # short reason when not ok


# Device -> gateway
class Hello(BaseMessage):
    type: Literal["hello"] = "hello"
    device_id: str
    app_version: str
    capabilities: list[str]
    sig: str


class ErrorInfo(BaseModel):
    code: ErrorCode
    message: str


class Result(BaseMessage):
    type: Literal["result"] = "result"
    id: str
    ok: bool
    data: Any = None
    error: ErrorInfo | None = None

    @model_validator(mode="after")
    def _exactly_one(self) -> Result:
        if self.ok and (self.data is None or self.error is not None):
            raise ValueError("ok result needs data and no error")
        if not self.ok and (self.error is None or self.data is not None):
            raise ValueError("failed result needs an error and no data")
        return self


class Event(BaseMessage):
    type: Literal["event"] = "event"
    name: str
    payload: dict[str, Any]
    ts: int


class Ask(BaseMessage):
    """The assistant sheet asks a question (typed or already transcribed). `id` is the app's outbox id."""

    type: Literal["ask"] = "ask"
    id: str
    text: str = Field(min_length=1, max_length=4000)
    speak: bool = False  # also stream the answer back as `speech` audio (the ElevenLabs voice)
    image: str | None = Field(default=None, min_length=1, max_length=64)  # id of a screenshot sent earlier as `image` frames


class Audio(BaseMessage):
    """One piece of a spoken question (16-bit mono PCM, base64). `id` is the app's turn id; `last` ends the utterance and starts the turn:
    the gateway transcribes it (whisper), replies with `transcript`, then answers like an `ask` with speak=true."""

    type: Literal["audio"] = "audio"
    id: str
    seq: int = Field(ge=0)
    rate: int = Field(ge=8000, le=48000)
    data: str = Field(max_length=200_000)
    last: bool = False
    image: str | None = Field(default=None, min_length=1, max_length=64)  # the screenshot this spoken question is about (on any frame; the last one wins)


class Image(BaseMessage):
    """One piece of a shared screenshot (JPEG or PNG, base64), sent when the owner taps "Share screen". `id` names it; later `ask`/`audio` frames
    point at it with `image`. `last` completes it. The gateway keeps it briefly, reads it with the local vision model and never forwards the pixels."""

    type: Literal["image"] = "image"
    id: str = Field(min_length=1, max_length=64)
    seq: int = Field(ge=0)
    mime: Literal["image/jpeg", "image/png"] = "image/jpeg"
    data: str = Field(max_length=180_000)
    last: bool = False


class Decision(BaseMessage):
    """the owner's tap on an approval card (notification button or the card it opened). Strict: exact strings only, no coercion. The gateway
    forwards it to the shell, which re-reads its own copy of the card and decides what the answer may do (a notification cannot Approve a
    `details` card). Nothing here is trusted beyond the card id and the two words."""

    model_config = {"extra": "ignore", "strict": True}

    type: Literal["decision"] = "decision"
    askId: str = Field(pattern=ASK_ID)
    choice: Literal["Approve", "Deny"]
    via: Literal["notification", "overlay"]


class Pong(BaseMessage):
    type: Literal["pong"] = "pong"
    t: int


DEVICE_TYPES = {
    "hello": Hello,
    "result": Result,
    "event": Event,
    "ask": Ask,
    "audio": Audio,
    "image": Image,
    "decision": Decision,
    "pong": Pong,
}

DeviceMessage = Union[Hello, Result, Event, Ask, Audio, Image, Decision, Pong]


def parse_device_message(text: str) -> DeviceMessage:
    if len(text.encode("utf-8")) > MAX_FRAME_BYTES:
        raise ProtocolError("frame exceeds 256 KiB")
    try:
        obj = json.loads(text)
    except json.JSONDecodeError as e:
        raise ProtocolError(f"invalid JSON: {e}") from e
    if not isinstance(obj, dict):
        raise ProtocolError("frame must be a JSON object")
    msg_type = obj.get("type")
    if msg_type not in DEVICE_TYPES:
        raise ProtocolError(f"unknown device message type: {msg_type!r}")
    try:
        return DEVICE_TYPES[msg_type](**obj)
    except Exception as e:
        raise ProtocolError(f"invalid {msg_type} message: {e}") from e


def dump(msg: BaseMessage) -> str:
    return msg.model_dump_json(exclude_none=True)
