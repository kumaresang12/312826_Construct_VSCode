# Internationalisation Design Options — Construct Platform

**Date:** June 2, 2026
**Scope:** Construct VS Code Extension · Integration Hub · Enterprise Memory
**Status:** Design Discussion / Pre-Implementation

---

## Background

The Construct platform currently operates entirely in English across all three systems. This document evaluates two approaches to internationalising the platform end-to-end, covering the VS Code extension UI, Integration Hub orchestration and prompts, and Enterprise Memory stored content.

### System Architecture Overview

```
┌─────────────────────────────────────────┐
│  Tier 1: Construct VS Code Extension    │  TypeScript + React webview
│  Button labels, panel titles, errors,   │  → Currently hardcoded English
│  form placeholders, status messages     │
└───────────────────┬─────────────────────┘
                    │ HTTP / SSE
┌───────────────────▼─────────────────────┐
│  Tier 2: Integration Hub (IH)           │  Python — FastAPI
│  System prompts, skill files, agent     │  → All authored in English
│  orchestration, LLM call assembly       │
└───────────────────┬─────────────────────┘
                    │ retrieval / storage
┌───────────────────▼─────────────────────┐
│  Tier 3: Enterprise Memory (EM)         │  Python — vector + structured store
│  SA plan phase names, journey steps,    │  → Ingested and stored in English
│  tags, metadata, saved artifacts        │
└───────────────────┬─────────────────────┘
                    │
┌───────────────────▼─────────────────────┐
│  Tier 4: LLM Output                     │  Claude / GPT-class models
│  Generated prose, plans, summaries      │  → Defaults to English
└─────────────────────────────────────────┘
```

---

## Core Design Principle (Common to Both Approaches)

Regardless of which approach is chosen, the following principles apply:

- **English remains the canonical internal language.** All prompts, stored content, and system identifiers are authored in English.
- **Translation happens at the edges** — UI rendering and LLM output generation.
- **A `SUPPORTED_LOCALES` constant** is defined and consumed by all three systems to prevent divergence between teams.
- **`Accept-Language` HTTP header** is the propagation mechanism from the extension to IH and EM.

---

## Approach A — Constrained: Fixed Supported Language Set

### Overview

The platform officially supports a defined, finite list of languages. All localisation work — UI translation files, pre-translated EM content, IH prompt tuning — is scoped exclusively to this list.

**Proposed initial set:** English · French · Spanish · German · Japanese · Mandarin (zh)

**Recommended MVP subset:** English · French · Spanish · German *(CJK languages added in V1.1 after quality validation)*

---

### Tier-by-Tier Design

#### Tier 1 — VS Code Extension UI

- All hardcoded strings replaced with `vscode.l10n.t(...)` (extension host) and `@vscode/l10n` (React webview).
- Translation catalogues are static JSON files, one per supported locale:
  ```
  package.nls.json          ← English source of truth
  package.nls.fr.json       ← French
  package.nls.es.json       ← Spanish
  package.nls.de.json       ← German
  package.nls.ja.json       ← Japanese
  package.nls.zh.json       ← Mandarin
  ```
- VS Code detects the locale from `VSCODE_NLS_CONFIG` automatically — no configuration required from the user.
- A CI lint rule enforces that every string goes through `l10n.t()` — no raw string literals in UI code.
- Adding a new supported language requires only adding a new JSON file. No code changes.

#### Tier 2 — Integration Hub

- IH exposes a `LocaleMiddleware` class that:
  1. Reads the `Accept-Language` header on every incoming request.
  2. Validates it against `SUPPORTED_LOCALES`; unknown locales fall back to `en` with a logged warning.
  3. Injects a fixed-position language instruction into every LLM system prompt:  
     `"The user's preferred language is {language}. Respond entirely in {language}. Do not translate SA plan codes, system identifiers, or technical acronyms."`
  4. Passes the resolved locale downstream to EM on all read/write calls.
- Prompt files (`.md` skill files, Python prompt strings) remain in English — the LLM reasons in English and outputs in the target language.

#### Tier 3 — Enterprise Memory

- **Pre-translation at deploy time**: The SA plan catalogue (application-managed-services, custom-software-development, etc.) is a bounded, known set. Phase names and step labels are translated once for all supported locales by a one-off batch job and stored as a translation table in EM.
- At runtime, serving a phase name is a **lookup**, not an LLM call:
  ```json
  {
    "phase_name": "Discover & Envision",
    "translations": {
      "fr": "Découvrir et Envisager",
      "es": "Descubrir y Envisionar",
      "de": "Entdecken und Visionieren",
      "ja": "発見とビジョン",
      "zh": "发现与设想"
    }
  }
  ```
- For user-generated artifacts (saved journeys, custom tags): the translation is performed **once at write time** using the LLM, stored, and served deterministically on all subsequent reads. No re-translation across sessions.

#### Tier 4 — LLM Output

Handled entirely by Tier 2. Once the language instruction is injected consistently, LLM prose output is in the correct language. No additional work at this tier.

---

### Architecture Diagram

```
┌──────────────────────────────────────────────────┐
│  Shared Config (all three systems import this)   │
│  SUPPORTED_LOCALES = [en, fr, es, de, ja, zh]    │
│  DEFAULT_LOCALE    = en                          │
└──────┬──────────────────────────────┬────────────┘
       │                              │
┌──────▼──────────┐         ┌─────────▼──────────┐
│  Extension      │         │  IH                │
│  vscode.l10n    │─────────▶  LocaleMiddleware  │
│  6 nls.json     │ A-L hdr │  validates locale  │
│  files, no      │         │  injects to prompt │
│  hardcoding     │         │  passes locale     │
└─────────────────┘         └─────────┬──────────┘
                                       │
                            ┌──────────▼──────────┐
                            │  EM                 │
                            │  Pre-translated     │
                            │  phase name table   │
                            │  (deploy-time job)  │
                            │  Runtime = O(1)     │
                            │  lookup, no drift   │
                            └─────────────────────┘
```

---

### Scaling Assessment

| Concern | Rating | Notes |
|---|---|---|
| UI translation consistency | ✅ Excellent | Static JSON files, version-controlled, human-reviewable |
| Phase name consistency across sessions | ✅ Excellent | Pre-computed, stored — same label every time |
| Adding a new supported language | ✅ Clean process | 4 steps: NLS file, locale enum, EM batch job, QA pass |
| LLM output quality | ✅ Good for European; ⚠️ Needs validation for CJK | Japanese/Mandarin technical output quality varies by model |
| Operational complexity | ✅ Low | Deploy-time translation job is the only extra operation |
| Risk of cross-team divergence | ✅ Low | Single shared `SUPPORTED_LOCALES` constant |

### Trade-offs

**Advantages:**
- Deterministic, consistent output — same translation of a phase name every time, every session
- Pre-translated catalogue eliminates runtime LLM cost for structured labels
- Finite scope makes QA realistic
- Adding a new language has a well-defined, repeatable process
- CJK languages can be explicitly scoped and quality-gated before release

**Disadvantages:**
- Users outside the supported set get English fallback with no warning unless explicitly surfaced
- Initial one-off work to translate the full SA plan catalogue across all 6 locales
- Japanese and Mandarin require human review of LLM-generated translations before go-live

---

## Approach B — Unconstrained: Open-Ended Locale Support

### Overview

The platform accepts any locale the VS Code editor is configured to, passes it through the chain, and relies on the LLM to handle output language at runtime. No pre-defined list of supported languages.

---

### Tier-by-Tier Design

#### Tier 1 — VS Code Extension UI

- Same `vscode.l10n` / `@vscode/l10n` mechanism as Approach A.
- However, translation JSON files must either:
  - Cover all possible locales (not feasible), or
  - Fall back to English for any locale without a file (meaning the UI is still English for unsupported locales while the LLM output is in the user's language — a jarring inconsistency)

#### Tier 2 — Integration Hub

- Accepts any `Accept-Language` value and injects it into the system prompt without validation.
- No locale enum — the instruction is formed dynamically from whatever the client sends.

#### Tier 3 — Enterprise Memory

- English-only storage. Every retrieval of a phase name or label is followed by LLM translation at runtime if the locale is not English.
- No pre-computed translation table.

#### Tier 4 — LLM Output

Same as Approach A — handled by the language instruction in Tier 2.

---

### Architecture Diagram

```
┌─────────────────┐         ┌──────────────────────┐
│  Extension      │         │  IH                  │
│  vscode.l10n    │─────────▶  Accepts any locale  │
│  Falls back to  │ A-L hdr │  Injects to prompt   │
│  English for    │         │  (no validation)     │
│  unknown locales│         └──────────┬───────────┘
└─────────────────┘                    │
                            ┌──────────▼──────────┐
                            │  EM                 │
                            │  English storage    │
                            │  Translate every    │
                            │  retrieval via LLM  │
                            └─────────────────────┘
```

---

### Scaling Assessment

| Concern | Rating | Notes |
|---|---|---|
| UI translation consistency | ⚠️ Mixed | UI falls back to English; LLM output is in target language — inconsistent UX |
| Phase name consistency across sessions | ❌ Poor | Same phase re-translated each session; drift guaranteed over time |
| Adding a new language | ⚠️ Undefined process | "It just works" — until it doesn't |
| LLM output quality | ⚠️ Unknown until hit | No validation gate; a Welsh-locale user gets untested Welsh output |
| Operational complexity | ✅ Low upfront | No batch jobs, no catalogues |
| Runtime LLM cost | ❌ Higher | Every structured label retrieval triggers a translation call |
| Risk of cross-team divergence | ❌ High | No shared contract; teams evolve independently |

### Trade-offs

**Advantages:**
- Near-zero upfront localisation work
- Theoretically supports any language without code changes
- Faster to an initial demo

**Disadvantages:**
- Phase names and journey labels will differ between sessions — "Discover & Envision" becomes something slightly different every retrieval
- The UI (extension) will be English for any language without a translation file, while the chat/LLM layer is in the target language — a split experience
- No ability to QA language quality before it reaches a user
- Prompt injection risk: a malicious or malformed `Accept-Language` header with embedded text could influence LLM behaviour if not sanitised
- Runtime translation adds latency and LLM token cost on every EM retrieval

---

## Side-by-Side Comparison

| Factor | Approach A — Constrained | Approach B — Unconstrained |
|---|---|---|
| **UI hardcoding removed** | ✅ Yes, completely | ✅ Yes, for supported locales |
| **Consistent label rendering** | ✅ Deterministic | ❌ Drifts across sessions |
| **UI + chat language parity** | ✅ Both in target language | ❌ UI English, chat in target language |
| **Runtime LLM translation cost** | ✅ None (lookup) | ❌ Every retrieval |
| **Security (header injection)** | ✅ Validated and bounded | ⚠️ Raw locale value injected into prompts |
| **QA feasibility** | ✅ Finite, testable | ❌ Untestable at scale |
| **Onboarding a new language** | ✅ Defined 4-step process | ⚠️ Implicit, no validation |
| **CJK support readiness** | ⚠️ Explicit V1.1 scope | ❌ Unvalidated |
| **Initial engineering effort** | Medium | Low |
| **Production readiness** | ✅ High | ⚠️ Prototype-grade |

---

## Recommendation

**Approach A (Constrained)** is recommended for a system targeting production.

The key differentiators are:

1. **Consistency** — Phase names and journey labels are stored translations, not re-generated on every retrieval. Users see the same labels across sessions, which is a baseline requirement for a professional tool.

2. **Security** — The `Accept-Language` header is validated against a known set before it touches a prompt. Approach B injects an unvalidated user-controlled string into LLM system prompts.

3. **UI/Chat parity** — A user whose VS Code is in French should see French everywhere, not French in the chat and English in the panel headers. Approach A guarantees this; Approach B cannot.

4. **Defined process for growth** — Adding a 7th language in Approach A is a four-step procedure with a QA gate. In Approach B it "just works" until it silently doesn't.

### Suggested Phasing

| Phase | Scope |
|---|---|
| **MVP** | en, fr, es, de — full UI + IH + EM localisation |
| **V1.1** | ja, zh — add after LLM output quality validation for CJK technical content |
| **V2** | Locale-aware EM migration tooling for existing English-only stored artifacts |

---

*Prepared for internal review. Not for external distribution.*
