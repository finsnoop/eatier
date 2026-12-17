-- Migration 048: Correct the header banner's page_location label
-- Date: 2026-09-26
--
-- WHY
-- The header banner is rendered on EVERY page - it is part of the app shell
-- (src/app/core/layout.component.html), not of any one page's content. But its rows
-- were seeded with page_location = 'homepage':
--
--   INSERT ... 'Top of page banner', 'homepage', 'header', 728, 90, 1
--
-- which is simply wrong, and it disagrees with every other site-wide placement in the
-- same seed (footer, inline_content and sidebar all use 'all_pages'). It is invisible
-- today only because the serving registry treats the header as site-wide and therefore
-- does not filter page_location at all. The moment anyone adds a page-scoped header
-- variant, or a report that groups revenue by page_location, the mislabel produces a
-- wrong answer.
--
-- WHAT
-- Relabel position = 'header' rows to 'all_pages'.
--
-- SAFETY
-- This is a data-correctness change with no behavioural effect: adSpaceRegistry.js marks
-- the header space pageLocation 'any', so the serving query never filters page_location
-- for it, before or after this migration. Deliberately NOT 'homepage' in the registry
-- either, because deploy_entire_project.sh recreates the backend container before it
-- runs migrations - filtering on 'all_pages' in code while the database still said
-- 'homepage' would briefly serve an empty header slot.
--
-- The hero (position = 'hero', sold as "Homepage Banner") keeps page_location =
-- 'homepage': unlike the header, that one really is rendered only in the /about hero
-- carousel, and / is a redirect to /about.
--
-- IDEMPOTENT: safe to run more than once.

UPDATE ad_placements
SET page_location = 'all_pages'
WHERE position = 'header'
  AND page_location IS DISTINCT FROM 'all_pages';

DO $$
DECLARE
    relabelled INTEGER;
    still_scoped INTEGER;
BEGIN
    SELECT COUNT(*) INTO relabelled
    FROM ad_placements
    WHERE position = 'header' AND page_location = 'all_pages';

    -- Anything still scoped to a single page would re-introduce the mislabel.
    SELECT COUNT(*) INTO still_scoped
    FROM ad_placements
    WHERE position = 'header' AND page_location IS DISTINCT FROM 'all_pages';

    RAISE NOTICE 'Migration 048 complete: % header placement(s) now labelled all_pages, % still page-scoped', relabelled, still_scoped;

    IF still_scoped > 0 THEN
        RAISE EXCEPTION 'Migration 048: % header placement(s) are still scoped to a single page but the header renders site-wide.', still_scoped;
    END IF;
END $$;
