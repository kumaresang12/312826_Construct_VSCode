"""S3 upload service for Canvas file attachments and adaptive agent code."""

from __future__ import annotations

import io
import json
import logging
import tarfile
import uuid
from pathlib import Path

import boto3
from botocore.exceptions import BotoCoreError, ClientError

from app.core.config import settings

logger = logging.getLogger(__name__)

# urllib3 logs a spurious HeaderParsingError warning when parsing MinIO responses
# on Python 3.14. The uploads succeed (200 OK + ETag) — this silences the noise.
logging.getLogger("urllib3.connection").setLevel(logging.ERROR)


def _get_client():
    """
    Build a boto3 S3 client from settings.

    Falls back to boto3's default credential chain (IAM role, env vars, ~/.aws)
    when aws_access_key_id is not explicitly configured.
    """
    kwargs: dict = {"region_name": settings.aws_region}
    if settings.aws_access_key_id and settings.aws_secret_access_key:
        kwargs["aws_access_key_id"] = settings.aws_access_key_id
        kwargs["aws_secret_access_key"] = settings.aws_secret_access_key
    if settings.s3_endpoint_url:
        # LocalStack or other local S3-compatible endpoint — not used in production.
        kwargs["endpoint_url"] = settings.s3_endpoint_url
    return boto3.client("s3", **kwargs)


def upload_text_file(content: str, filename: str, user_id: str) -> str:
    """
    Upload text content to S3 and return the object key.

    Key format: {prefix}/{user_id}/{uuid}/{filename}

    Args:
        content:  UTF-8 text content of the file.
        filename: Original filename (used as the final key segment).
        user_id:  Authenticated user ID — used to namespace the key.

    Returns:
        The S3 object key of the uploaded file.

    Raises:
        RuntimeError: If S3 bucket is not configured or the upload fails.
    """
    if not settings.s3_bucket_name:
        raise RuntimeError("S3 bucket is not configured (S3_BUCKET_NAME is empty).")

    key = f"{settings.s3_key_prefix}/{user_id}/{uuid.uuid4()}/{filename}"

    try:
        client = _get_client()
        client.put_object(
            Bucket=settings.s3_bucket_name,
            Key=key,
            Body=content.encode("utf-8"),
            ContentType="text/plain",
        )
        logger.info("[S3_UPLOAD] Uploaded '%s' → s3://%s/%s", filename, settings.s3_bucket_name, key)
        return key
    except (BotoCoreError, ClientError) as exc:
        logger.error("[S3_UPLOAD] Failed to upload '%s': %s", filename, exc)
        raise RuntimeError(f"S3 upload failed: {exc}") from exc


def upload_agent_folder(output_dir: Path, agent_id: str, user_id: str) -> str:
    """Upload all files in a generated agent folder to S3.

    Each file is stored at:
        {s3_agent_prefix}/{user_id}/{agent_id}/{relative_file_path}

    Args:
        output_dir: Absolute path to the generated agent folder.
        agent_id:   Agent identifier — used to namespace the S3 keys.
        user_id:    Authenticated user ID — mirrors the upload endpoint's key scoping.

    Returns:
        The S3 key prefix under which all files were stored
        (i.e. ``{s3_agent_prefix}/{user_id}/{agent_id}``).

    Raises:
        RuntimeError: If S3 bucket is not configured or any upload fails.
    """
    if not settings.s3_bucket_name:
        raise RuntimeError("S3 bucket is not configured (S3_BUCKET_NAME is empty).")

    client = _get_client()
    prefix = f"{settings.s3_agent_prefix}/{user_id}/{agent_id}"
    uploaded = 0

    for file_path in sorted(output_dir.rglob("*")):
        if not file_path.is_file():
            continue
        relative = file_path.relative_to(output_dir)
        key = f"{prefix}/{relative}"
        try:
            content = file_path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            logger.warning("[S3_AGENT] Skipping binary file: %s", relative)
            continue
        try:
            client.put_object(
                Bucket=settings.s3_bucket_name,
                Key=key,
                Body=content.encode("utf-8"),
                ContentType="text/plain",
            )
            logger.debug("[S3_AGENT] Uploaded '%s' → s3://%s/%s", relative, settings.s3_bucket_name, key)
            uploaded += 1
        except (BotoCoreError, ClientError) as exc:
            logger.error("[S3_AGENT] Failed to upload '%s': %s", relative, exc)
            raise RuntimeError(f"S3 agent upload failed for {relative}: {exc}") from exc

    logger.info("[S3_AGENT] Uploaded %d files for agent '%s' under s3://%s/%s", uploaded, agent_id, settings.s3_bucket_name, prefix)
    return prefix


def stream_agent_files(files: dict[str, str], agent_id: str, user_id: str) -> str:
    """Stream in-memory agent files directly to S3 without a tmp folder.

    Each file is stored at:
        {s3_agent_prefix}/{user_id}/{agent_id}/{relative_path}

    Args:
        files:     Mapping of relative path → file content (as produced by
                   ``builder.render_agent_to_memory``).
        agent_id:  Agent identifier — used to namespace the S3 keys.
        user_id:   Authenticated user ID — mirrors the upload endpoint's key scoping.

    Returns:
        The S3 key prefix under which all files were stored
        (i.e. ``{s3_agent_prefix}/{user_id}/{agent_id}``).

    Raises:
        RuntimeError: If S3 bucket is not configured or any upload fails.
    """
    if not settings.s3_bucket_name:
        raise RuntimeError("S3 bucket is not configured (S3_BUCKET_NAME is empty).")

    client = _get_client()
    prefix = f"{settings.s3_agent_prefix}/{user_id}/{agent_id}"

    for relative_path, content in files.items():
        key = f"{prefix}/{relative_path}"
        try:
            client.put_object(
                Bucket=settings.s3_bucket_name,
                Key=key,
                Body=content.encode("utf-8"),
                ContentType="text/plain",
            )
            logger.debug("[S3_AGENT] Streamed '%s' → s3://%s/%s", relative_path, settings.s3_bucket_name, key)
        except (BotoCoreError, ClientError) as exc:
            logger.error("[S3_AGENT] Failed to stream '%s': %s", relative_path, exc)
            raise RuntimeError(f"S3 agent upload failed for {relative_path}: {exc}") from exc

    logger.info("[S3_AGENT] Streamed %d files for agent '%s' → s3://%s/%s", len(files), agent_id, settings.s3_bucket_name, prefix)
    return prefix


def upload_agent_tarball(output_dir: Path, agent_id: str, user_id: str) -> str:
    """Pack a generated agent folder into a gzipped tarball and upload to S3.

    Reads files from disk, builds a .tar.gz in memory via io.BytesIO, then
    uploads as a single PUT — one S3 request regardless of how many files.

    Key format: {s3_agent_prefix}/{user_id}/{agent_id}.tar.gz

    Args:
        output_dir: Absolute path to the generated agent folder.
        agent_id:   Agent identifier — used to name the tarball.
        user_id:    Authenticated user ID — used to scope the S3 key.

    Returns:
        The S3 key of the uploaded tarball.

    Raises:
        RuntimeError: If S3 bucket is not configured or the upload fails.
    """
    if not settings.s3_bucket_name:
        raise RuntimeError("S3 bucket is not configured (S3_BUCKET_NAME is empty).")

    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        for file_path in sorted(output_dir.rglob("*")):
            if file_path.is_file():
                arcname = f"{agent_id}/{file_path.relative_to(output_dir).as_posix()}"
                tar.add(file_path, arcname=arcname)

    key = f"{settings.s3_agent_prefix}/{user_id}/{agent_id}.tar.gz"
    try:
        _get_client().put_object(
            Bucket=settings.s3_bucket_name,
            Key=key,
            Body=buffer.getvalue(),
            ContentType="application/gzip",
        )
    except (BotoCoreError, ClientError) as exc:
        logger.error("[S3_AGENT] Failed to upload tarball for '%s': %s", agent_id, exc)
        raise RuntimeError(f"S3 agent tarball upload failed: {exc}") from exc

    logger.info("[S3_AGENT] Uploaded tarball for agent '%s' → s3://%s/%s", agent_id, settings.s3_bucket_name, key)
    return key


def stream_agent_tarball(files: dict[str, str], agent_id: str, user_id: str) -> str:
    """Pack in-memory agent files into a gzipped tarball and stream to S3.

    Builds a .tar.gz entirely in memory via io.BytesIO — no tmp folder written —
    then uploads as a single PUT.

    Key format: {s3_agent_prefix}/{user_id}/{agent_id}.tar.gz

    Args:
        files:     Mapping of relative path → file content (as produced by
                   ``builder.render_agent_to_memory``).
        agent_id:  Agent identifier — used to name the tarball.
        user_id:   Authenticated user ID — used to scope the S3 key.

    Returns:
        The S3 key of the uploaded tarball.

    Raises:
        RuntimeError: If S3 bucket is not configured or the upload fails.
    """
    if not settings.s3_bucket_name:
        raise RuntimeError("S3 bucket is not configured (S3_BUCKET_NAME is empty).")

    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        for relative_path, content in files.items():
            encoded = content.encode("utf-8")
            info = tarfile.TarInfo(name=f"{agent_id}/{relative_path}")
            info.size = len(encoded)
            tar.addfile(info, io.BytesIO(encoded))

    key = f"{settings.s3_agent_prefix}/{user_id}/{agent_id}.tar.gz"
    try:
        _get_client().put_object(
            Bucket=settings.s3_bucket_name,
            Key=key,
            Body=buffer.getvalue(),
            ContentType="application/gzip",
        )
    except (BotoCoreError, ClientError) as exc:
        logger.error("[S3_AGENT] Failed to stream tarball for '%s': %s", agent_id, exc)
        raise RuntimeError(f"S3 agent tarball stream failed: {exc}") from exc

    logger.info("[S3_AGENT] Streamed tarball for agent '%s' → s3://%s/%s", agent_id, settings.s3_bucket_name, key)
    return key


def download_and_extract_agent_tarball(agent_id: str, user_id: str) -> tuple[dict[str, str], str]:
    """Download the agent tarball from S3 and extract its files in memory.

    Fetches {s3_agent_prefix}/{user_id}/{agent_id}.tar.gz, decompresses it,
    and returns a mapping of relative file paths to their text contents plus
    the agent display name read from the embedded config.json.
    Binary files are skipped with a warning.

    Args:
        agent_id: Agent identifier used to locate the tarball on S3.
        user_id:  Authenticated user ID that scopes the S3 key.

    Returns:
        Tuple of (files, agent_name) where files maps relative path strings →
        UTF-8 file contents (paths are relative to the agent root, i.e. the
        leading ``{agent_id}/`` prefix is stripped), and agent_name is the
        display name from config.json (empty string if not found).

    Raises:
        RuntimeError: S3 not configured, object not found, or download fails.
    """
    if not settings.s3_bucket_name:
        raise RuntimeError("S3 bucket is not configured (S3_BUCKET_NAME is empty).")

    key = f"{settings.s3_agent_prefix}/{user_id}/{agent_id}.tar.gz"
    logger.info("[S3_AGENT] Downloading tarball for agent '%s' from s3://%s/%s", agent_id, settings.s3_bucket_name, key)

    try:
        response = _get_client().get_object(Bucket=settings.s3_bucket_name, Key=key)
        body = response["Body"].read()
    except (BotoCoreError, ClientError) as exc:
        logger.error("[S3_AGENT] Failed to download tarball for '%s': %s", agent_id, exc)
        raise RuntimeError(f"S3 agent tarball download failed: {exc}") from exc

    files: dict[str, str] = {}
    prefix = f"{agent_id}/"

    with tarfile.open(fileobj=io.BytesIO(body), mode="r:gz") as tar:
        for member in tar.getmembers():
            if not member.isfile():
                continue
            # Strip the leading agent_id/ prefix that stream_agent_tarball adds.
            rel_path = member.name[len(prefix):] if member.name.startswith(prefix) else member.name
            f = tar.extractfile(member)
            if f is None:
                continue
            raw = f.read()
            try:
                files[rel_path] = raw.decode("utf-8")
            except UnicodeDecodeError:
                logger.warning("[S3_AGENT] Skipping binary file in tarball: %s", member.name)

    # Extract display name from config.json so the FE can use it as the folder name.
    agent_name = ""
    config_content = files.get("config.json", "")
    if config_content:
        try:
            agent_name = json.loads(config_content).get("agent", {}).get("name", "")
        except (json.JSONDecodeError, AttributeError):
            pass

    logger.info("[S3_AGENT] Extracted %d files for agent '%s' (name=%r)", len(files), agent_id, agent_name)
    return files, agent_name
