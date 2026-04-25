CREATE TABLE IF NOT EXISTS cases (
  case_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  premise TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  initial_character_slugs TEXT [] NOT NULL DEFAULT '{}',
  initial_evidence_slugs TEXT [] NOT NULL DEFAULT '{}',
  prompt_profile JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(prompt_profile) = 'object'),
  accusation_responses JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(accusation_responses) = 'object'),
  initial_notes JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(initial_notes) = 'array'),
  opening_message TEXT NOT NULL DEFAULT '',
  companion_opening_message TEXT,
  solution JSONB NOT NULL CHECK (jsonb_typeof(solution) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE
  cases
ADD
  COLUMN IF NOT EXISTS initial_character_slugs TEXT [] NOT NULL DEFAULT '{}';

ALTER TABLE
  cases
ADD
  COLUMN IF NOT EXISTS initial_evidence_slugs TEXT [] NOT NULL DEFAULT '{}';

ALTER TABLE
  cases
ADD
  COLUMN IF NOT EXISTS prompt_profile JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(prompt_profile) = 'object');

ALTER TABLE
  cases
ADD
  COLUMN IF NOT EXISTS accusation_responses JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(accusation_responses) = 'object');

ALTER TABLE
  cases
ADD
  COLUMN IF NOT EXISTS initial_notes JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(initial_notes) = 'array');

ALTER TABLE
  cases
ADD
  COLUMN IF NOT EXISTS opening_message TEXT NOT NULL DEFAULT '';

ALTER TABLE
  cases
ADD
  COLUMN IF NOT EXISTS companion_opening_message TEXT;

CREATE TABLE IF NOT EXISTS characters (
  character_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id BIGINT NOT NULL REFERENCES cases(case_id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  demeanor TEXT NOT NULL,
  voice_profile TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '',
  secret_profile JSONB NOT NULL CHECK (jsonb_typeof(secret_profile) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (case_id, slug)
);

CREATE INDEX IF NOT EXISTS characters_case_id_idx ON characters (case_id);

CREATE TABLE IF NOT EXISTS evidence_items (
  evidence_item_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id BIGINT NOT NULL REFERENCES cases(case_id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('document', 'image', 'audio', 'video')),
  description TEXT NOT NULL,
  location_label TEXT NOT NULL,
  storage_key TEXT,
  metadata JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (case_id, slug)
);

CREATE INDEX IF NOT EXISTS evidence_items_case_id_idx ON evidence_items (case_id);

CREATE TABLE IF NOT EXISTS evidence_processing_jobs (
  evidence_processing_job_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  evidence_item_id BIGINT NOT NULL REFERENCES evidence_items(evidence_item_id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN (
      'pending',
      'processing',
      'completed',
      'failed',
      'cancelled'
    )
  ),
  payload JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS evidence_processing_jobs_evidence_item_id_idx ON evidence_processing_jobs (evidence_item_id);

CREATE INDEX IF NOT EXISTS evidence_processing_jobs_status_idx ON evidence_processing_jobs (status);

CREATE TABLE IF NOT EXISTS unlock_rules (
  unlock_rule_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id BIGINT NOT NULL REFERENCES cases(case_id) ON DELETE CASCADE,
  rule_slug TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (
    trigger_type IN ('message_keyword', 'analysis', 'accusation')
  ),
  response_text TEXT NOT NULL,
  system_event_text TEXT NOT NULL,
  trigger_config JSONB NOT NULL CHECK (jsonb_typeof(trigger_config) = 'object'),
  unlock_config JSONB NOT NULL CHECK (jsonb_typeof(unlock_config) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (case_id, rule_slug)
);

CREATE INDEX IF NOT EXISTS unlock_rules_case_id_idx ON unlock_rules (case_id);

CREATE TABLE IF NOT EXISTS investigation_sessions (
  investigation_session_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id BIGINT NOT NULL REFERENCES cases(case_id) ON DELETE RESTRICT,
  player_external_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'partial', 'solved')),
  unlocked_character_slugs TEXT [] NOT NULL DEFAULT '{}',
  unlocked_evidence_slugs TEXT [] NOT NULL DEFAULT '{}',
  flags JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(flags) = 'array'),
  notes JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(notes) = 'array'),
  runtime_state JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(runtime_state) = 'object'),
  last_outcome TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE
  investigation_sessions
ADD
  COLUMN IF NOT EXISTS runtime_state JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(runtime_state) = 'object');

ALTER TABLE
  investigation_sessions
ADD
  COLUMN IF NOT EXISTS session_token TEXT;

CREATE INDEX IF NOT EXISTS investigation_sessions_case_id_idx ON investigation_sessions (case_id);

CREATE TABLE IF NOT EXISTS conversation_messages (
  conversation_message_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  investigation_session_id BIGINT NOT NULL REFERENCES investigation_sessions(investigation_session_id) ON DELETE CASCADE,
  author TEXT NOT NULL CHECK (author IN ('player', 'character', 'system')),
  character_id BIGINT REFERENCES characters(character_id) ON DELETE
  SET
    NULL,
    content TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS conversation_messages_session_id_idx ON conversation_messages (investigation_session_id);

CREATE INDEX IF NOT EXISTS conversation_messages_created_at_idx ON conversation_messages (created_at);

CREATE TABLE IF NOT EXISTS accusation_attempts (
  accusation_attempt_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  investigation_session_id BIGINT NOT NULL REFERENCES investigation_sessions(investigation_session_id) ON DELETE CASCADE,
  suspect_slug TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('correct', 'partial', 'wrong')),
  rationale TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS accusation_attempts_session_id_idx ON accusation_attempts (investigation_session_id);

CREATE TABLE IF NOT EXISTS investigation_runtime_checkpoints (
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  parent_checkpoint_id TEXT,
  checkpoint BYTEA NOT NULL,
  metadata BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);

CREATE INDEX IF NOT EXISTS investigation_runtime_checkpoints_thread_idx ON investigation_runtime_checkpoints (thread_id, checkpoint_ns, checkpoint_id DESC);

CREATE TABLE IF NOT EXISTS investigation_runtime_checkpoint_writes (
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  write_idx INTEGER NOT NULL,
  channel TEXT NOT NULL,
  value BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (
    thread_id,
    checkpoint_ns,
    checkpoint_id,
    task_id,
    write_idx
  )
);

CREATE INDEX IF NOT EXISTS investigation_runtime_checkpoint_writes_thread_idx ON investigation_runtime_checkpoint_writes (
  thread_id,
  checkpoint_ns,
  checkpoint_id,
  write_idx
);