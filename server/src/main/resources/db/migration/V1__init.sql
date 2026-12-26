CREATE TABLE accounts (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  empire_id INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE ticks (
  tick BIGINT PRIMARY KEY,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  report JSONB NOT NULL,
  snapshot BYTEA NOT NULL
);
CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  empire_id INT NOT NULL,
  payload JSONB NOT NULL,          -- the empire's full order list, replaced on resubmit
  submitted_tick BIGINT NOT NULL,
  executed_tick BIGINT             -- null until consumed
);
CREATE UNIQUE INDEX orders_pending ON orders (empire_id) WHERE executed_tick IS NULL;
