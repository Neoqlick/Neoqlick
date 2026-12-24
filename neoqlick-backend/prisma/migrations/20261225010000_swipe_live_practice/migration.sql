-- A practice Live: a status of the row, so every reader that asks for LIVE leaves it out.
-- Nothing else goes in this migration: a new enum value cannot be used in the transaction that adds it.
ALTER TYPE "SwipeLiveStatus" ADD VALUE IF NOT EXISTS 'PRACTICE';
