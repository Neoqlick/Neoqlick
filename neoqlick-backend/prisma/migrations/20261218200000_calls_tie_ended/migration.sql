-- A match or a conversation that ended during a call ends the call as itself, not as a block.
-- Additive: one enum value, nothing is rewritten. The value is only used after this migration commits.
ALTER TYPE "AdultCallEnd" ADD VALUE IF NOT EXISTS 'TIE_ENDED';
