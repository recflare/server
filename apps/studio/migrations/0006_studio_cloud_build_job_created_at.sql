-- idx_studio_build_job_queue leads with status, so it can't serve an unfiltered ORDER BY created_at.
CREATE INDEX IF NOT EXISTS idx_studio_build_job_created ON studio_cloud_build_job(created_at);
