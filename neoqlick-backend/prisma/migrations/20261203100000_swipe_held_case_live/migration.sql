-- A deleted host's open serious Live reports are kept as a detached held case, like Flash and Now.
-- Additive: one enum value, nothing is rewritten. The value is only used after this migration commits.
ALTER TYPE "SwipeHeldCaseKind" ADD VALUE IF NOT EXISTS 'LIVE';
