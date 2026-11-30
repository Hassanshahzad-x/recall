"""Thin wrapper over the Anthropic SDK.

Everything that talks to Claude goes through `LLM`, so tests can swap in a fake
(`set_llm`) and the rest of the app can check `get_llm() is None` to fall back
to extractive (no-AI) behaviour when no API key is configured.
"""

import logging
from collections.abc import Callable, Iterator
from typing import Any

import anthropic
from pydantic import BaseModel

from app.config import get_settings

log = logging.getLogger(__name__)

# Server-side refusal fallback: if a safety classifier declines, the API retries
# on a fallback model within the same call instead of returning nothing.
_FALLBACK = {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}


class LLMError(RuntimeError):
    """A model call failed in a way the caller should surface (refusal, truncation, API error)."""


class LLM:
    def __init__(self, api_key: str) -> None:
        s = get_settings()
        self.client = anthropic.Anthropic(api_key=api_key, max_retries=3, timeout=120)
        self.answer_model = s.answer_model
        self.fast_model = s.fast_model

    def stream_text(self, system: str, messages: list[dict], max_tokens: int = 4000) -> Iterator[str]:
        try:
            with self.client.beta.messages.stream(
                model=self.answer_model,
                max_tokens=max_tokens,
                system=system,
                messages=messages,
                output_config={"effort": "medium"},
                **_FALLBACK,
            ) as stream:
                yield from stream.text_stream
                final = stream.get_final_message()
        except anthropic.APIError as e:
            raise LLMError(_describe(e)) from e
        _check_stop(final)

    def parse[T: BaseModel](
        self, system: str, prompt: str, schema: type[T], *, fast: bool = False, max_tokens: int = 4000
    ) -> T:
        model = self.fast_model if fast else self.answer_model
        extra = {} if fast else _FALLBACK  # fallbacks="default" is for the Opus/Sonnet tier
        try:
            resp = self.client.beta.messages.parse(
                model=model,
                max_tokens=max_tokens,
                system=system,
                messages=[{"role": "user", "content": prompt}],
                output_format=schema,
                output_config={"effort": "low"},
                **extra,
            )
        except anthropic.APIError as e:
            raise LLMError(_describe(e)) from e
        _check_stop(resp)
        if resp.parsed_output is None:
            raise LLMError("Model returned no structured output")
        return resp.parsed_output

    def run_tools(
        self,
        system: str,
        prompt: str,
        tools: list[dict],
        handle: Callable[[str, dict], str],
        max_calls: int = 4,
        max_tokens: int = 4000,
    ) -> tuple[str, int]:
        """Manual tool loop. `handle(name, input)` executes one call and returns text.

        Returns (final_text, tool_calls_made). After `max_calls`, tools are removed
        so the model must answer with what it has.
        """
        messages: list[dict[str, Any]] = [{"role": "user", "content": prompt}]
        calls = 0
        while True:
            allow_tools = calls < max_calls
            try:
                resp = self.client.beta.messages.create(
                    model=self.answer_model,
                    max_tokens=max_tokens,
                    system=system,
                    messages=messages,
                    tools=tools if allow_tools else [],
                    output_config={"effort": "medium"},
                    **_FALLBACK,
                )
            except anthropic.APIError as e:
                raise LLMError(_describe(e)) from e
            _check_stop(resp)
            tool_uses = [b for b in resp.content if b.type == "tool_use"]
            if resp.stop_reason != "tool_use" or not tool_uses:
                return "".join(b.text for b in resp.content if b.type == "text").strip(), calls
            messages.append({"role": "assistant", "content": resp.content})
            results = []
            for tu in tool_uses:
                calls += 1
                try:
                    out, is_error = handle(tu.name, dict(tu.input)), False
                except ValueError as e:  # argument validation failure: tell the model, don't crash
                    out, is_error = f"Invalid arguments: {e}", True
                results.append({"type": "tool_result", "tool_use_id": tu.id, "content": out, "is_error": is_error})
            messages.append({"role": "user", "content": results})


def _check_stop(msg: Any) -> None:
    if msg.stop_reason == "refusal":
        raise LLMError("The model declined to answer this request.")
    if msg.stop_reason == "max_tokens":
        log.warning("LLM output truncated at max_tokens")


def _describe(e: anthropic.APIError) -> str:
    if isinstance(e, anthropic.AuthenticationError):
        return "Anthropic API key is invalid."
    if isinstance(e, anthropic.RateLimitError):
        return "AI provider rate limit reached. Try again shortly."
    if isinstance(e, anthropic.APIConnectionError):
        return "Could not reach the AI provider."
    if isinstance(e, anthropic.APIStatusError) and e.status_code >= 500:
        return "AI provider is temporarily unavailable."
    return "AI request failed."


_llm: LLM | None = None
_overridden = False


def get_llm() -> LLM | None:
    global _llm
    if _overridden:
        return _llm
    key = get_settings().anthropic_api_key
    if key and _llm is None:
        _llm = LLM(key)
    return _llm if key else None


def set_llm(llm: Any) -> None:
    """Test hook: force a specific LLM (or None for no-AI mode)."""
    global _llm, _overridden
    _llm, _overridden = llm, True
