-- ============================================
-- Team-Inbox: Landing-Feedback im Staff-Dashboard
-- Einmal in Supabase -> SQL Editor laufen lassen.
-- Idempotent: kann mehrfach ausgeführt werden.
-- ============================================

CREATE OR REPLACE FUNCTION public.get_team_feedback(p_limit integer DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _guard jsonb;
BEGIN
  -- Nutzt die bestehende Dashboard-Funktion als Staff-Auth-Gate.
  _guard := public.get_team_dashboard();

  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(f) ORDER BY f.created_at DESC)
    FROM (
      SELECT id, name, email, message, created_at
      FROM public.feedback
      ORDER BY created_at DESC
      LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 25), 50))
    ) f
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.get_team_feedback(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_team_feedback(integer) TO authenticated;

-- Kontrolle:
-- SELECT public.get_team_feedback(8);
