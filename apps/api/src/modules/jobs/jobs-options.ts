export const JOBS_OPTIONS = Symbol('JOBS_OPTIONS');

export interface JobsOptions {
  /** The worker process works and schedules jobs; the API only sends them. */
  worker: boolean;
}
