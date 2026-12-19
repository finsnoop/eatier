-- Migration 068: keep businesses.average_rating / total_reviews in step with reviews.
-- Nothing updated them, so restaurant pages showed "No reviews yet / 0.0" above real
-- reviews and the directory could not sort by rating.
DO $$
BEGIN
  IF to_regclass('public.reviews') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'businesses' AND column_name = 'average_rating') THEN
    RETURN;
  END IF;

  CREATE OR REPLACE FUNCTION itiyum_refresh_business_rating(p_business UUID) RETURNS VOID AS $fn$
    UPDATE businesses b SET
      average_rating = COALESCE((SELECT ROUND(AVG(r.rating)::numeric, 2) FROM reviews r WHERE r.business_id = p_business AND r.status = 'published'), 0),
      total_reviews  = (SELECT COUNT(*) FROM reviews r WHERE r.business_id = p_business AND r.status = 'published')
    WHERE b.id = p_business
  $fn$ LANGUAGE sql;

  CREATE OR REPLACE FUNCTION itiyum_reviews_rollup() RETURNS TRIGGER AS $fn$
  BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.business_id IS NOT NULL THEN
      PERFORM itiyum_refresh_business_rating(OLD.business_id);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.business_id IS NOT NULL
       AND (TG_OP = 'INSERT' OR NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.rating IS DISTINCT FROM OLD.rating OR NEW.status IS DISTINCT FROM OLD.status) THEN
      PERFORM itiyum_refresh_business_rating(NEW.business_id);
    END IF;
    RETURN NULL;
  END;
  $fn$ LANGUAGE plpgsql;

  DROP TRIGGER IF EXISTS trg_reviews_rollup ON reviews;
  CREATE TRIGGER trg_reviews_rollup
    AFTER INSERT OR UPDATE OF rating, status, business_id OR DELETE ON reviews
    FOR EACH ROW EXECUTE FUNCTION itiyum_reviews_rollup();

  PERFORM itiyum_refresh_business_rating(b.id) FROM businesses b;
END $$;
