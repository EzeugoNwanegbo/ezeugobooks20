-- Applied by hand 2026-12-19 during the storage cleanup. These two indexes came
-- with the pool tables (20261219130000) but the live search functions never use
-- them (idx_scan 0): they compute distances in a CTE, as document_chunks does,
-- which has no such indexes either. 78 MB on a 500 MB free-plan database.
DROP INDEX IF EXISTS public.idx_pool_chunks_embedding_hnsw;
DROP INDEX IF EXISTS public.idx_pool_chunks_content_trgm;
