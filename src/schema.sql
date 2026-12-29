-- SPDX-License-Identifier: AGPL-3.0-or-later
CREATE TABLE IF NOT EXISTS containers (
 id TEXT PRIMARY KEY COLLATE NOCASE,
 name TEXT NOT NULL, kind TEXT NOT NULL, country TEXT NOT NULL DEFAULT '',
 updated TEXT NOT NULL DEFAULT (date('now')), version INTEGER NOT NULL DEFAULT 1,
 cover TEXT REFERENCES pictures(id)
) STRICT;
CREATE TABLE IF NOT EXISTS areas (
 id TEXT PRIMARY KEY, box TEXT NOT NULL REFERENCES containers(id),
 sheet INTEGER NOT NULL CHECK(sheet BETWEEN 1 AND 99999), name TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, UNIQUE(box,sheet)
) STRICT;
CREATE TABLE IF NOT EXISTS batches (
 id TEXT PRIMARY KEY, box TEXT REFERENCES containers(id),
 sheet INTEGER CHECK(sheet>=1), mode TEXT NOT NULL, notes TEXT NOT NULL,
 expected INTEGER, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 finished TEXT, receipt TEXT UNIQUE, area TEXT REFERENCES areas(id)
) STRICT;
CREATE TABLE IF NOT EXISTS pictures (
 id TEXT PRIMARY KEY, box TEXT REFERENCES containers(id),
 batch TEXT REFERENCES batches(id), side TEXT NOT NULL,
 width INTEGER NOT NULL, height INTEGER NOT NULL,
 digest TEXT NOT NULL UNIQUE, extension TEXT NOT NULL, provenance TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS files (
 id TEXT PRIMARY KEY REFERENCES pictures(id), avif BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS types (
 id TEXT PRIMARY KEY, details TEXT NOT NULL CHECK(json_valid(details))
) STRICT;
CREATE TABLE IF NOT EXISTS coins (
 num INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL REFERENCES batches(id),
 row_no INTEGER, pocket INTEGER, position TEXT,
 type_id TEXT NOT NULL REFERENCES types(id),
 front TEXT NOT NULL REFERENCES pictures(id), back TEXT REFERENCES pictures(id),
 details TEXT NOT NULL CHECK(json_valid(details)), version INTEGER NOT NULL DEFAULT 1,
 box TEXT REFERENCES containers(id), area TEXT REFERENCES areas(id),
 CHECK(box IS NULL OR area IS NULL),
 CHECK((row_no IS NULL AND pocket IS NULL AND position IS NULL) OR
       (row_no IS NOT NULL AND pocket IS NOT NULL AND position IS NOT NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS coins_type ON coins(type_id);
CREATE TABLE IF NOT EXISTS changes (
 num INTEGER NOT NULL REFERENCES coins(num), version INTEGER NOT NULL,
 previous TEXT NOT NULL CHECK(json_valid(previous)),
 changed TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(num,version)
) STRICT;
CREATE TABLE IF NOT EXISTS previews (
 id TEXT PRIMARY KEY REFERENCES pictures(id), avif BLOB NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS coins_box ON coins(box,row_no,pocket,position COLLATE NOCASE);
CREATE UNIQUE INDEX IF NOT EXISTS coins_area ON coins(area,row_no,pocket,position COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS captures (
 num INTEGER NOT NULL REFERENCES coins(num), batch TEXT NOT NULL REFERENCES batches(id),
 front TEXT NOT NULL REFERENCES pictures(id), back TEXT REFERENCES pictures(id),
 front_region TEXT NOT NULL CHECK(json_valid(front_region)),
 back_region TEXT CHECK(json_valid(back_region)),
 row_no INTEGER, pocket INTEGER, position TEXT,
 PRIMARY KEY(num,front)
) STRICT;
CREATE INDEX IF NOT EXISTS captures_batch ON captures(batch,front);
CREATE TABLE IF NOT EXISTS receipts (
 id TEXT PRIMARY KEY, batch TEXT NOT NULL REFERENCES batches(id),
 created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 version INTEGER, preview TEXT, result TEXT NOT NULL CHECK(json_valid(result)),
 UNIQUE(batch,version,preview)
) STRICT;
CREATE INDEX IF NOT EXISTS receipts_batch ON receipts(batch);
-- Ein Zusatzfoto oder ein gemeinsam aufgenommenes Paar gehört immer genau
-- einem vorhandenen Stück. Es hat weder einen Aufnahmeort noch eine Blattserie.
CREATE TABLE IF NOT EXISTS supplements (
 id TEXT PRIMARY KEY REFERENCES pictures(id),
 num INTEGER NOT NULL REFERENCES coins(num),
 kind TEXT NOT NULL CHECK(kind IN ('vorn','hinten','detail','rand','paar')),
 back TEXT UNIQUE REFERENCES pictures(id),
 created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 pending INTEGER NOT NULL DEFAULT 1 CHECK(pending IN (0,1)),
 topics TEXT NOT NULL CHECK(json_valid(topics) AND json_type(topics)='array'),
 CHECK((kind='paar')=(back IS NOT NULL) AND id IS NOT back)
) STRICT;
CREATE INDEX IF NOT EXISTS supplements_coin ON supplements(num,pending);
