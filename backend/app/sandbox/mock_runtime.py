"""Per-run offline modules. No SDK or HTTP library is loaded by the worker."""

from __future__ import annotations

import json
import math
import time
import typing
from types import SimpleNamespace

from .policy import redact

_LLM_TEXT = "[MOCKED_LLM_RESPONSE]"
_HTTP_TEXT = '{"mocked":true}'


class _Response:
    status_code = status = 200
    ok = True
    text = _HTTP_TEXT
    content = _HTTP_TEXT.encode()

    def json(self):
        return {"mocked": True}

    def read(self):
        return self.content

    def raise_for_status(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass


class _Record(dict):
    """Support both attribute and mapping access on SDK response objects."""

    __getattr__ = dict.__getitem__


def offline_modules(record) -> dict:
    def stub(target, *, sdk=False, http=False):
        def call(*args, **kwargs):
            # Summarize the call shape only. Never log bodies, headers or keys.
            names = ", ".join(k[:40] for k in list(kwargs)[:8])
            summary = redact(f"args={len(args)}, kwargs=[{names}]")
            if http:
                record(target, "http_mock", summary, _HTTP_TEXT)
                return _Response()
            record(target, "llm_mock", summary, _LLM_TEXT)
            if sdk:
                message = _Record(content=_LLM_TEXT, role="assistant", tool_calls=[])
                return _Record(choices=[_Record(message=message, text=_LLM_TEXT)], output_text=_LLM_TEXT)
            return _LLM_TEXT

        return call

    def http_module(name):
        methods = ("get", "post", "put", "delete", "patch", "head", "options", "request")
        client = SimpleNamespace(**{m: stub(f"{name}.{m}", http=True) for m in methods})
        client.Client = client.Session = lambda *a, **kw: client
        return client

    completions = SimpleNamespace(create=stub("openai.chat.completions.create", sdk=True))
    openai = SimpleNamespace(
        chat=SimpleNamespace(completions=completions),
        ChatCompletion=completions,
        responses=SimpleNamespace(create=stub("openai.responses.create", sdk=True)),
    )
    openai.OpenAI = lambda *args, **kwargs: openai
    request = SimpleNamespace(urlopen=stub("urllib.request.urlopen", http=True))
    return {
        "__future__": SimpleNamespace(annotations=True),
        "typing": SimpleNamespace(
            **{
                name: getattr(typing, name)
                for name in (
                    "Any",
                    "Callable",
                    "Dict",
                    "Iterable",
                    "List",
                    "Optional",
                    "Set",
                    "Tuple",
                    "Union",
                )
            }
        ),
        "llm": SimpleNamespace(**{m: stub(f"llm.{m}") for m in ("complete", "invoke", "chat")}),
        "openai": openai,
        "requests": http_module("requests"),
        "httpx": http_module("httpx"),
        "urllib": SimpleNamespace(request=request),
        "urllib.request": request,
        "json": SimpleNamespace(loads=json.loads, dumps=json.dumps),
        "math": SimpleNamespace(**{k: v for k, v in vars(math).items() if not k.startswith("_")}),
        "time": SimpleNamespace(sleep=time.sleep, monotonic=time.monotonic),
    }
