ALTER TABLE "payment_transactions" ADD COLUMN "seq_no" integer NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "payment_transactions_seq_no_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_payment_transactions_seq_no" ON "payment_transactions" USING btree ("seq_no");
