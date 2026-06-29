"""
Audit trail endpoints — RIAI-7367.

POST /v1/audit/events  — write an audit event (called by extension on every step change)
GET  /v1/audit/events  — paginated + filtered history for a step
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.audit import AuditEvent
from services.keycloak.dependency import TokenClaims, get_token_claims

logger = logging.getLogger(__name__)

router = APIRouter()

# ── Helpers ───────────────────────────────────────────────────────────────────

_SUMMARIES: dict[str, str] = {
    "agent.assigned":                "Agent assigned",
    "agent.reassigned":              "Agent reassigned",
    "agent.removed":                 "Agent removed",
    "prompt.updated":                "Prompt updated",
    "step.configuration.updated":    "Step configuration updated",
    "step.tools.updated":            "Tools updated",
    "step.execution.started":        "Execution started",
    "step.execution.failed":         "Execution failed",
    "step.artifact.generated":       "Artifact generated",
}


def _build_summary(event_type: str, event_data: dict[str, Any]) -> str:
    base = _SUMMARIES.get(event_type, event_type.replace(".", " ").title())
    agent_name    = event_data.get("agent_name") or event_data.get("agentName")
    tool_name     = event_data.get("tool_name")  or event_data.get("toolName")
    artifact_file = event_data.get("artifact_file")
    changed_fields: list[str] = event_data.get("changed_fields") or []
    if agent_name and event_type.startswith("agent."):
        return f"{base} — {agent_name}"
    if tool_name and event_type.startswith("step.tools."):
        return f"{base} — {tool_name}"
    if event_type == "step.artifact.generated" and artifact_file:
        return f"{base} — {artifact_file}"
    if event_type == "step.configuration.updated" and changed_fields:
        label_map = {
            "stepName": "name",
            "stepDescription": "description",
            "stepType": "type",
            "mapStep": "map step",
            "step_name": "name",
            "modification": "configuration",
        }
        labels = [label_map.get(f, f) for f in changed_fields]
        return f"Step {', '.join(labels)} updated"
    return base


# ── Request / Response schemas ────────────────────────────────────────────────

AuditEventType = Literal[
    "agent.assigned",
    "agent.reassigned",
    "agent.removed",
    "prompt.updated",
    "step.configuration.updated",
    "step.tools.updated",
    "step.execution.started",
    "step.execution.failed",
    "step.artifact.generated",
]

AuditSection = Literal["overview", "agent", "tool", "execution", "artifact"]


class AuditEventCreate(BaseModel):
    event_type: AuditEventType
    section: AuditSection
    resource_type: str
    resource_id: str
    step_id: str | None = None
    journey_id: str | None = None
    tenant_id: str
    user_id: str
    username: str | None = None
    event_data: dict[str, Any] = {}


class AuditEventCreated(BaseModel):
    id: UUID
    occurred_at: datetime


class Actor(BaseModel):
    user_id: str
    username: str | None


class AuditEventItem(BaseModel):
    event_id: UUID
    summary: str
    timestamp: datetime
    activity_type: str
    section: str
    actor: Actor
    event_data: dict[str, Any]


class AvailableFilters(BaseModel):
    sections: list[str]
    users: list[Actor]
    activity_types: list[str]


class AuditEventsResponse(BaseModel):
    total: int
    limit: int
    offset: int
    sort: str
    events: list[AuditEventItem]
    available_filters: AvailableFilters


# ── Endpoints ─────────────────────────────────────────────────────────────────

@router.post("/events", response_model=AuditEventCreated, status_code=201)
async def create_audit_event(
    body: AuditEventCreate,
    token_claims: TokenClaims = Depends(get_token_claims),  # noqa: ARG001
    db: AsyncSession = Depends(get_db),
) -> AuditEventCreated:
    """Write a single audit event. Called fire-and-forget by the extension."""
    event = AuditEvent(
        event_type=body.event_type,
        section=body.section,
        resource_type=body.resource_type,
        resource_id=body.resource_id,
        step_id=body.step_id,
        journey_id=body.journey_id,
        tenant_id=body.tenant_id,
        user_id=body.user_id,
        username=body.username,
        event_data=body.event_data,
    )
    db.add(event)
    await db.commit()
    await db.refresh(event)
    logger.info(
        "audit_event created event_type=%s resource_id=%s user=%s",
        body.event_type,
        body.resource_id,
        body.user_id,
    )
    return AuditEventCreated(id=event.id, occurred_at=event.occurred_at)


@router.get("/events", response_model=AuditEventsResponse)
async def get_audit_events(
    step_id: str | None = Query(default=None),
    journey_id: str | None = Query(default=None),
    sections: list[str] = Query(default=[]),
    activity_type: str | None = Query(default=None),
    user_id: str | None = Query(default=None),
    start_date: datetime | None = Query(default=None),
    end_date: datetime | None = Query(default=None),
    q: str | None = Query(default=None, description="Full-text search in summary / event_data"),
    limit: int = Query(default=50, ge=1, le=10000),
    offset: int = Query(default=0, ge=0),
    sort: str = Query(default="desc", pattern="^(asc|desc)$"),
    token_claims: TokenClaims = Depends(get_token_claims),  # noqa: ARG001
    db: AsyncSession = Depends(get_db),
) -> AuditEventsResponse:
    """Return paginated, filtered audit history for a step."""

    # --- base filter ---
    base_stmt = select(AuditEvent)
    if step_id:
        base_stmt = base_stmt.where(AuditEvent.step_id == step_id)
    if journey_id:
        base_stmt = base_stmt.where(AuditEvent.journey_id == journey_id)
    if sections:
        base_stmt = base_stmt.where(AuditEvent.section.in_(sections))
    if activity_type:
        base_stmt = base_stmt.where(AuditEvent.event_type == activity_type)
    if user_id:
        base_stmt = base_stmt.where(AuditEvent.user_id == user_id)
    if start_date:
        base_stmt = base_stmt.where(AuditEvent.occurred_at >= start_date)
    if end_date:
        base_stmt = base_stmt.where(AuditEvent.occurred_at <= end_date)
    if q:
        escaped = q.replace("\\", "\\\\").replace("%", r"\%").replace("_", r"\_")
        pattern = f"%{escaped}%"
        base_stmt = base_stmt.where(
            or_(
                AuditEvent.event_type.ilike(pattern, escape="\\"),
                AuditEvent.username.ilike(pattern, escape="\\"),
                cast(AuditEvent.event_data, String).ilike(pattern, escape="\\"),
            )
        )

    # --- total count ---
    count_stmt = select(func.count()).select_from(base_stmt.subquery())
    total: int = (await db.execute(count_stmt)).scalar_one()

    # --- paginated rows ---
    order_col = (
        AuditEvent.occurred_at.asc() if sort == "asc" else AuditEvent.occurred_at.desc()
    )
    rows_stmt = base_stmt.order_by(order_col).offset(offset).limit(limit)
    rows = list((await db.execute(rows_stmt)).scalars().all())

    # --- available_filters (distinct column queries — no full row fetch) ---
    def _scope(stmt: Any) -> Any:
        if step_id:
            stmt = stmt.where(AuditEvent.step_id == step_id)
        if journey_id:
            stmt = stmt.where(AuditEvent.journey_id == journey_id)
        return stmt

    seen_sections       = sorted(r[0] for r in (await db.execute(_scope(select(AuditEvent.section).distinct()))).all())
    seen_activity_types = sorted(r[0] for r in (await db.execute(_scope(select(AuditEvent.event_type).distinct()))).all())
    users_rows          = (await db.execute(_scope(select(AuditEvent.user_id, AuditEvent.username).distinct()))).all()
    seen_users = [Actor(user_id=r[0], username=r[1]) for r in users_rows]

    events = [
        AuditEventItem(
            event_id=row.id,
            summary=_build_summary(row.event_type, row.event_data),
            timestamp=row.occurred_at,
            activity_type=row.event_type,
            section=row.section,
            actor=Actor(user_id=row.user_id, username=row.username),
            event_data=row.event_data,
        )
        for row in rows
    ]

    return AuditEventsResponse(
        total=total,
        limit=limit,
        offset=offset,
        sort=sort,
        events=events,
        available_filters=AvailableFilters(
            sections=seen_sections,
            users=seen_users,
            activity_types=seen_activity_types,
        ),
    )

