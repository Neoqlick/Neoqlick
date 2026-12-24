-- The words a member hides from the comments of the Lives they host: private to the member. The
-- previous API never reads or writes it, so the deploy needs no other order.

-- CreateTable
CREATE TABLE "swipe_live_hidden_words" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "word" VARCHAR(40) NOT NULL,
    "key" VARCHAR(40) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "swipe_live_hidden_words_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "swipe_live_hidden_words_user_id_key_key" ON "swipe_live_hidden_words"("user_id", "key");

-- AddForeignKey
ALTER TABLE "swipe_live_hidden_words" ADD CONSTRAINT "swipe_live_hidden_words_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
