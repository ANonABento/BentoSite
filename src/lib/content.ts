import fs from 'node:fs';
import path from 'node:path';
import portfolio from '@/content/portfolio.json';
import type { ViewfinderItem } from '@/components/Viewfinder/types';

export type Project = {
  id: string;
  name: string;
  shortDescription: string;
  description: string;
  category: string;
  status: 'Completed' | 'In Progress';
  technologies: string[];
  links: { github?: string; docs?: string; liveDemo?: string; site?: string };
  media: {
    featuredImage?: string;
    images?: string[];
    /** What the viewfinder shows, in order. Without it: the images, then the live demo. */
    viewfinder?: ViewfinderItem[];
    /** A short muted loop (mp4) cut from real footage; the board card plays it on hover. */
    preview?: string;
  };
  /** Where it was built: a hackathon, course, job, or "Personal". */
  context?: string;
  /** Only awards a source actually states. */
  award?: string;
  /** The award in a few words, for card badges. */
  awardShort?: string;
  /** "YYYY" or "YYYY-MM" */
  dateCompleted: string;
  /** Shown instead of the date when set, e.g. a job's "Aug 2026 - Present". */
  period?: string;
};

const PROJECTS_DIR = path.join(process.cwd(), 'src/content/projects');

let cache: Project[] | undefined;

/** Every project, newest first. Cached in production; read fresh in dev so edits (and /studio saves) show on reload. */
export function getProjects(): Project[] {
  if (cache && process.env.NODE_ENV === 'production') return cache;
  cache = fs
    .readdirSync(PROJECTS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const raw = fs.readFileSync(path.join(PROJECTS_DIR, f), 'utf8');
      // Drafting notes must never ship to the public site.
      if (raw.includes('TODO(')) throw new Error(`${f} still contains a TODO note`);
      return JSON.parse(raw) as Project;
    })
    .sort((a, b) => b.dateCompleted.localeCompare(a.dateCompleted) || a.name.localeCompare(b.name));
  return cache;
}

export function getProject(id: string): Project | undefined {
  return getProjects().find((p) => p.id === id);
}

/** Featured projects in the order listed in portfolio.json. */
export function getFeatured(): Project[] {
  return portfolio.featured.map((id) => {
    const project = getProject(id);
    if (!project) throw new Error(`portfolio.json features unknown project "${id}"`);
    return project;
  });
}

export function getCategories(): string[] {
  return [...new Set(getProjects().map((p) => p.category))].sort();
}

export function formatDate(date: string): string {
  const [year, month] = date.split('-');
  if (!month) return year;
  return new Date(Number(year), Number(month) - 1).toLocaleString('en-US', { month: 'short', year: 'numeric' });
}

export type Job = (typeof portfolio.experience)[number] & {
  details?: string;
  site?: string;
  note?: string;
  images?: string[];
  viewfinder?: ViewfinderItem[];
};

const JOB_PREFIX = 'job-';
const PORTFOLIO_PATH = path.join(process.cwd(), 'src/content/portfolio.json');

/** Board-card id for an experience, e.g. `job-rlwrld`. */
export function jobCardId(experienceId: string): string {
  return `${JOB_PREFIX}${experienceId}`;
}

/** The experience id behind a `job-…` card, or null. */
export function experienceIdOf(cardId: string): string | null {
  return cardId.startsWith(JOB_PREFIX) ? cardId.slice(JOB_PREFIX.length) : null;
}

/** Experience entries, read from disk so a /studio save shows on the next load. */
export function getExperience(): Job[] {
  const data = JSON.parse(fs.readFileSync(PORTFOLIO_PATH, 'utf8')) as { experience: Job[] };
  return data.experience;
}

/** One experience as a project, so the board and /studio can treat it as a card. */
export function jobProject(job: Job): Project {
  const images = job.images ?? [];
  const fromViewfinder = job.viewfinder?.find((item) => item.kind === 'image')?.src;
  return {
    id: jobCardId(job.id),
    name: job.company,
    shortDescription: `${job.role}. ${job.summary}`,
    description: job.details ?? job.description,
    category: 'Experience',
    context: `${job.role}, ${job.location.split(',')[0]}`,
    status: 'Completed',
    technologies: job.technologies,
    links: { site: job.site },
    media: { featuredImage: images[0] ?? fromViewfinder, images, viewfinder: job.viewfinder },
    dateCompleted: job.period.slice(-4),
    period: job.period,
  };
}

/** Every experience as a card (`job-<id>`). Its intro row opens it; /studio can add its photos. */
export function getJobs(): Project[] {
  return getExperience().map(jobProject);
}

export function getJob(cardId: string): Job | undefined {
  const id = experienceIdOf(cardId);
  if (!id) return undefined;
  return getExperience().find((job) => job.id === id);
}

/** Rewrites one experience in portfolio.json. Dev-only callers; returns false if the id is unknown. */
export function updateJob(cardId: string, mutate: (job: Job) => void): boolean {
  const id = experienceIdOf(cardId);
  if (!id) return false;
  const data = JSON.parse(fs.readFileSync(PORTFOLIO_PATH, 'utf8')) as { experience: Job[] };
  const job = data.experience.find((entry) => entry.id === id);
  if (!job) return false;
  mutate(job);
  fs.writeFileSync(PORTFOLIO_PATH, JSON.stringify(data, null, 2) + '\n');
  return true;
}

export const profile = portfolio.personal;
export const about = portfolio.about;
export const skills = portfolio.skills;
export const experience = portfolio.experience;
export const education = portfolio.education;

/** Served from the site so it opens in the browser; `npm run resume` refreshes it from the Google Doc. */
export const RESUME_URL = '/Kevin-Jiang-Resume.pdf';

export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL}`
    : 'http://localhost:3000');
