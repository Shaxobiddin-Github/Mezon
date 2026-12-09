-- The clock that cancels an order nobody accepted has to find such orders across all merchants.
-- mezon_app cannot list orders of other organizations (RLS); it can only ask this one question,
-- the same way the pre-auth lookups work, and gets back nothing but the two ids.
GRANT SELECT ON TABLE "delivery_orders" TO mezon_auth_owner;--> statement-breakpoint
CREATE POLICY "delivery_orders_deadline_lookup" ON "delivery_orders" AS PERMISSIVE FOR SELECT TO "mezon_auth_owner" USING (true);--> statement-breakpoint
CREATE OR REPLACE FUNCTION delivery_orders_past_deadline(p_status text, p_now_ms bigint, p_limit integer)
RETURNS TABLE (organization_id text, order_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT o.organization_id::text, o.id::text
    FROM public.delivery_orders o
   WHERE o.status = p_status AND o.deadline_at_ms IS NOT NULL AND o.deadline_at_ms <= p_now_ms
   ORDER BY o.deadline_at_ms
   LIMIT LEAST(GREATEST(p_limit, 1), 500)
$$;--> statement-breakpoint
ALTER FUNCTION delivery_orders_past_deadline(text, bigint, integer) OWNER TO mezon_auth_owner;--> statement-breakpoint
REVOKE ALL ON FUNCTION delivery_orders_past_deadline(text, bigint, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION delivery_orders_past_deadline(text, bigint, integer) TO mezon_app;
