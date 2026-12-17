-- Two more job statuses, matching the Job Hunt app: an HR "screening" call and "ghosted" (no reply for weeks).
ALTER TABLE job_applications DROP CONSTRAINT IF EXISTS job_applications_status_check;
ALTER TABLE job_applications ADD CONSTRAINT job_applications_status_check
  CHECK (status IN ('wishlist', 'applied', 'screening', 'interviewing', 'offer', 'rejected', 'ghosted', 'withdrawn'));
