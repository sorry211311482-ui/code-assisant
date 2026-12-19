"""OpenAI-compatible Chat Completions transport. No retries or prompt logging."""

import json
import os
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Literal, TypedDict, Unpack

import httpx
from pydantic import BaseModel, Field

from ..config import Settings
from ..security.path_guard import RepoError


class FunctionCall(BaseModel):
    name: str = Field(min_length=1)
    arguments: str


class ToolCall(BaseModel):
    id: str = Field(min_length=1)
    type: Literal["function"]
    function: FunctionCall


class AssistantMessage(BaseModel):
    role: Literal["assistant"]
    content: str | None = None
    reasoning_content: str | None = Field(default=None, repr=False)
    tool_calls: list[ToolCall] | None = None


class Completion(BaseModel):
    message: AssistantMessage
    finish_reason: Literal["stop", "tool_calls", "length"]
    usage: dict[str, int]


class ChatOptions(TypedDict, total=False):
    model: str
    tools: list[dict]
    max_tokens: int
    response_format: dict


class DeepSeekClient:
    """Use complete(...).message for a final turn or stream(...) for raw SSE chunks.

    Both accept OpenAI messages, model, tools, max_tokens and response_format.
    An httpx.MockTransport can handle all requests in offline tests.
    """

    def __init__(self, *, transport: httpx.BaseTransport | None = None, timeout: float = 60):
        self.transport = transport
        self.timeout = timeout

    @property
    def model(self) -> str:
        return Settings.from_env().deepseek_model

    @contextmanager
    def _request(
        self,
        messages: list[dict],
        *,
        stream: bool,
        model: str | None = None,
        tools: list[dict] | None = None,
        max_tokens: int = 4000,
        response_format: dict | None = None,
    ) -> Iterator[httpx.Response]:
        settings = Settings.from_env()
        model = model or settings.deepseek_model
        allowed = os.environ.get("LLM_ALLOWED_MODELS", "").strip() or "deepseek-chat,deepseek-reasoner"
        if model not in {item.strip() for item in allowed.split(",")}:
            raise RepoError("INVALID_ARGUMENT", "模型未获允许。", "请选择白名单内的模型。", 400)
        key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
        if not key:
            raise RepoError("LLM_UPSTREAM_ERROR", "模型服务未配置。", "请在服务端配置模型密钥。", 502)
        body = {"model": model, "messages": messages, "stream": stream, "max_tokens": max_tokens}
        if tools:
            body["tools"] = tools
        if response_format:
            body["response_format"] = response_format
        if stream:
            body["stream_options"] = {"include_usage": True}
        url = settings.deepseek_base_url.rstrip("/") + "/chat/completions"
        is_loopback = False
        try:
            is_loopback = httpx.URL(url).host in {"127.0.0.1", "localhost", "::1"}
        except httpx.InvalidURL:
            is_loopback = False
        try:
            with (
                httpx.Client(
                    transport=self.transport,
                    timeout=self.timeout,
                    trust_env=not is_loopback,
                ) as client,
                client.stream(
                    "POST", url, json=body, headers={"Authorization": f"Bearer {key}"}
                ) as response,
            ):
                response.raise_for_status()
                yield response
                return
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, TypeError):
            # Do not propagate upstream error bodies, headers, URLs or validation inputs.
            pass
        raise RepoError(
            "LLM_UPSTREAM_ERROR", "模型请求失败或响应无效。", "检查模型配置或稍后重试。", 502
        )

    def complete(self, messages: list[dict], **options: Unpack[ChatOptions]) -> Completion:
        with self._request(messages, stream=False, **options) as response:
            data = json.loads(response.read())
            if (
                not isinstance(data, dict)
                or not isinstance(data.get("choices"), list)
                or not data["choices"]
            ):
                raise ValueError("Missing completion")
            choice = data["choices"][0]
            if not isinstance(choice, dict):
                raise TypeError("Malformed completion")
            # Providers can include nested cache and reasoning statistics in usage.
            usage = data.get("usage") or {}
            if not isinstance(usage, dict):
                raise TypeError("Malformed usage")
            counts = {
                k: usage[k] for k in ("prompt_tokens", "completion_tokens", "total_tokens") if k in usage
            }
            if any(type(n) is not int or n < 0 for n in counts.values()):
                raise ValueError("Malformed token count")
            result = Completion.model_validate({**choice, "usage": counts})
            message = result.message
            if result.finish_reason == "tool_calls":
                calls = message.tool_calls
                if not calls or len({c.id for c in calls}) != len(calls):
                    raise ValueError("Missing or ambiguous tool calls")
            elif result.finish_reason == "stop" and (
                message.tool_calls or not (message.content or "").strip()
            ):
                raise ValueError("Invalid final answer")
            return result

    def stream(self, messages: list[dict], **options: Unpack[ChatOptions]) -> Iterator[dict]:
        with self._request(messages, stream=True, **options) as response:
            for line in response.iter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    return
                chunk = json.loads(data)
                if not isinstance(chunk, dict) or not isinstance(chunk.get("choices"), list):
                    raise TypeError("Malformed stream chunk")
                yield chunk
            raise ValueError("Interrupted stream")
