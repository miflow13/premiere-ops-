import os

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb


_schema_ready = False


def database_url():
    return (
        os.getenv("DATABASE_URL", "").strip()
        or os.getenv("POSTGRES_URL", "").strip()
    )


def configured():
    return bool(database_url())


def connect():
    url = database_url()
    if not url:
        raise RuntimeError("Shared shipment database is not configured.")
    return psycopg.connect(url, connect_timeout=6, row_factory=dict_row)


def ensure_schema(conn):
    global _schema_ready
    if _schema_ready:
        return

    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS premier_shipments (
                id TEXT PRIMARY KEY,
                shipment_name TEXT NOT NULL,
                source_filename TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'In progress',
                imported_at TEXT NOT NULL DEFAULT '',
                saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                units INTEGER NOT NULL DEFAULT 0,
                models INTEGER NOT NULL DEFAULT 0,
                total_msrp NUMERIC NOT NULL DEFAULT 0,
                progress JSONB NOT NULL DEFAULT '{}'::jsonb,
                snapshot JSONB NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute(
            """
            CREATE INDEX IF NOT EXISTS premier_shipments_saved_at_idx
            ON premier_shipments (saved_at DESC)
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS premier_shipment_tombstones (
                id TEXT PRIMARY KEY,
                deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute(
            """
            CREATE INDEX IF NOT EXISTS premier_shipment_tombstones_deleted_at_idx
            ON premier_shipment_tombstones (deleted_at DESC)
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS premier_product_images (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL DEFAULT '',
                content_type TEXT NOT NULL,
                image_data BYTEA NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute(
            """
            CREATE INDEX IF NOT EXISTS premier_product_images_created_at_idx
            ON premier_product_images (created_at DESC)
            """
        )
    conn.commit()
    _schema_ready = True


def jsonb(value):
    return Jsonb(value)
