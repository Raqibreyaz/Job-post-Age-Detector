import { describe, expect, it } from 'vitest';
import {
  parseAshbyPayload,
  parseGreenhousePayload,
  parseLeverPayload,
  parseLinkedInPayload,
  parseNaukriPayload,
  parseSmartRecruitersPayload,
  parseWorkdayPayload
} from '../src/parsers/platforms';
import { detectPlatformFromUrl, parseJsonLdObject } from '../src/parsers/jsonld';
import {
  classifyFreshness,
  formatOriginalDateTooltip,
  formatPostedLabel,
  getAgeInDays,
  MS_PER_DAY
} from '../src/utils/date';

describe('LinkedIn Voyager API parser', () => {
  it('flags isReposted when listedAt and originalListedAt differ by more than 24 hours', () => {
    const originalMs = Date.UTC(2026, 7, 12, 9, 30, 0); // Aug 12, 2026
    const repostedMs = Date.UTC(2026, 11, 14, 11, 42, 0); // Dec 14, 2026

    const payload = {
      data: {
        '*elements': ['urn:li:fsd_jobPosting:4123456789']
      },
      included: [
        {
          $type: 'com.linkedin.voyager.dash.jobs.JobPosting',
          entityUrn: 'urn:li:fsd_jobPosting:4123456789',
          title: 'Senior Frontend Engineer',
          companyName: 'Acme Corp',
          listedAt: repostedMs,
          originalListedAt: originalMs,
          expireAt: Date.UTC(2027, 0, 15, 0, 0, 0)
        }
      ]
    };

    const records = parseLinkedInPayload(payload);
    expect(records).toHaveLength(1);

    const job = records[0]!;
    expect(job.jobId).toBe('4123456789');
    expect(job.platform).toBe('linkedin');
    expect(job.source).toBe('voyager-api');
    expect(job.postedAt).toBe(new Date(repostedMs).toISOString());
    expect(job.originalPostedAt).toBe(new Date(originalMs).toISOString());
    expect(job.expiresAt).toBe(new Date(Date.UTC(2027, 0, 15, 0, 0, 0)).toISOString());
    expect(job.isReposted).toBe(true);
    expect(job.title).toBe('Senior Frontend Engineer');
    expect(job.company).toBe('Acme Corp');
  });

  it('does NOT flag isReposted when listedAt and originalListedAt differ by <= 24 hours', () => {
    const originalMs = Date.UTC(2026, 11, 14, 10, 0, 0);
    const listedMs = originalMs + MS_PER_DAY; // exactly 24h

    const payload = {
      included: [
        {
          entityUrn: 'urn:li:fsd_jobPostingCard:(4987654321,JOB_DETAILS)',
          listedAt: listedMs,
          originalListedAt: originalMs
        }
      ]
    };

    const records = parseLinkedInPayload(payload);
    expect(records).toHaveLength(1);
    expect(records[0]?.jobId).toBe('4987654321');
    expect(records[0]?.isReposted).toBe(false);
  });

  it('merges title from sibling normalized Voyager entities sharing the same job ID', () => {
    const listedMs = Date.UTC(2026, 11, 10, 8, 15, 0);
    const payload = {
      included: [
        {
          entityUrn: 'urn:li:fsd_jobPosting:555666777',
          title: 'Staff TypeScript Engineer'
        },
        {
          jobPostingId: 555666777,
          listedAt: listedMs
        }
      ]
    };

    const records = parseLinkedInPayload(payload);
    expect(records).toHaveLength(1);
    expect(records[0]?.title).toBe('Staff TypeScript Engineer');
    expect(records[0]?.postedAt).toBe(new Date(listedMs).toISOString());
  });
});

describe('Naukri parser', () => {
  it('extracts createdDate (epoch ms) and jobId from search/detail payloads', () => {
    const createdMs = Date.UTC(2026, 11, 15, 6, 45, 0);
    const payload = {
      jobDetails: [
        {
          jobId: '181226001234',
          title: 'Principal Engineer - React',
          companyName: 'TechNova India',
          createdDate: createdMs,
          jdURL: '/job-listings-principal-engineer-react-technova-bengaluru-181226001234'
        }
      ]
    };

    const records = parseNaukriPayload(payload);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      jobId: '181226001234',
      postedAt: new Date(createdMs).toISOString(),
      platform: 'naukri',
      source: 'naukri-api',
      isReposted: false,
      title: 'Principal Engineer - React',
      company: 'TechNova India',
      url: 'https://www.naukri.com/job-listings-principal-engineer-react-technova-bengaluru-181226001234'
    });
  });

  it('falls back to jdURL suffix when jobId field is absent', () => {
    const createdMs = Date.UTC(2026, 11, 12, 12, 0, 0);
    const payload = {
      jobDetails: {
        title: 'Backend Engineer',
        createdDate: createdMs,
        jdURL: '/job-listings-backend-engineer-091226998877?src=jobsearchDesk'
      }
    };

    const records = parseNaukriPayload(payload);
    expect(records).toHaveLength(1);
    expect(records[0]?.jobId).toBe('091226998877');
  });
});

describe('Workday parser', () => {
  it('extracts startDate and endDate from /wday/cxs jobPostingInfo payload', () => {
    const payload = {
      jobPostingInfo: {
        jobReqId: 'R-20481',
        title: 'Staff Platform Engineer',
        startDate: '2026-12-01',
        endDate: '2027-01-31',
        externalUrl: 'https://acme.myworkdayjobs.com/en-US/Careers/job/Remote/Staff-Platform-Engineer_R-20481'
      },
      hiringOrganization: {
        name: 'Acme Inc'
      }
    };

    const records = parseWorkdayPayload(
      payload,
      'https://acme.myworkdayjobs.com/wday/cxs/acme/Careers/job/Remote/Staff-Platform-Engineer_R-20481'
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      jobId: 'R-20481',
      postedAt: '2026-12-01',
      expiresAt: '2027-01-31',
      platform: 'workday',
      source: 'workday-cxs',
      isReposted: false,
      title: 'Staff Platform Engineer'
    });
  });

  it('derives jobId from requestUrl tail when jobReqId is missing', () => {
    const payload = {
      jobPostingInfo: {
        title: 'Solutions Architect',
        startDate: '2026-12-10T15:00:00.000Z'
      }
    };

    const records = parseWorkdayPayload(
      payload,
      'https://corp.myworkdayjobs.com/wday/cxs/corp/External/job/NYC/Solutions-Architect_REQ991'
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.jobId).toBe('Solutions-Architect_REQ991');
    expect(records[0]?.postedAt).toBe('2026-12-10T15:00:00.000Z');
  });
});

describe('ATS parsers (Greenhouse, Lever, Ashby, SmartRecruiters)', () => {
  it('prefers first_published over updated_at for Greenhouse postings', () => {
    const payload = {
      jobs: [
        {
          id: 7123456,
          title: 'Security Engineer',
          first_published: '2026-11-20T10:00:00-05:00',
          updated_at: '2026-12-18T14:00:00-05:00',
          absolute_url: 'https://boards.greenhouse.io/acme/jobs/7123456'
        }
      ]
    };

    const records = parseGreenhousePayload(payload);
    expect(records).toHaveLength(1);
    expect(records[0]?.jobId).toBe('7123456');
    expect(records[0]?.postedAt).toBe('2026-11-20T15:00:00.000Z');
    expect(records[0]?.originalPostedAt).toBe('2026-11-20T15:00:00.000Z');
    expect(records[0]?.isReposted).toBe(false);
    expect(records[0]?.source).toBe('greenhouse-api');
  });

  it('extracts createdAt (epoch ms) for Lever postings', () => {
    const createdAt = Date.UTC(2026, 11, 16, 18, 30, 0);
    const records = parseLeverPayload([
      {
        id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        text: 'Design Engineer',
        createdAt,
        hostedUrl: 'https://jobs.lever.co/acme/a1b2c3d4-e5f6-7890-abcd-ef1234567890'
      }
    ]);

    expect(records).toHaveLength(1);
    expect(records[0]?.postedAt).toBe(new Date(createdAt).toISOString());
    expect(records[0]?.platform).toBe('lever');
  });

  it('extracts publishedAt for Ashby and releasedDate for SmartRecruiters', () => {
    const ashbyRecords = parseAshbyPayload({
      jobs: [
        {
          id: 'ashby-101',
          title: 'ML Engineer',
          publishedAt: '2026-12-17T09:00:00.000Z',
          jobUrl: 'https://jobs.ashbyhq.com/acme/ashby-101'
        }
      ]
    });
    expect(ashbyRecords).toHaveLength(1);
    expect(ashbyRecords[0]?.source).toBe('ashby-api');

    const srRecords = parseSmartRecruitersPayload({
      content: [
        {
          id: '744000012345678',
          name: 'Product Manager',
          releasedDate: '2026-12-08T11:20:00.000Z',
          company: { name: 'Global Corp' }
        }
      ]
    });
    expect(srRecords).toHaveLength(1);
    expect(srRecords[0]?.company).toBe('Global Corp');
    expect(srRecords[0]?.source).toBe('smartrecruiters-api');
  });
});

describe('JSON-LD universal parser', () => {
  it('extracts JobPosting inside nested @graph arrays', () => {
    const jsonLd = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebSite',
          name: 'Example Careers'
        },
        {
          '@type': ['WebPage', 'JobPosting'],
          identifier: {
            '@type': 'PropertyValue',
            name: 'Example',
            value: 'JOB-8891'
          },
          title: 'Distributed Systems Engineer',
          datePosted: '2026-12-14T11:42:00Z',
          validThrough: '2027-01-14T23:59:59Z',
          hiringOrganization: {
            '@type': 'Organization',
            name: 'Example Labs'
          },
          url: 'https://careers.example.com/jobs/8891'
        }
      ]
    };

    const records = parseJsonLdObject(jsonLd, 'https://careers.example.com/jobs/8891');
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual({
      jobId: 'JOB-8891',
      postedAt: '2026-12-14T11:42:00.000Z',
      expiresAt: '2027-01-14T23:59:59.000Z',
      isReposted: false,
      source: 'json-ld',
      platform: 'generic',
      title: 'Distributed Systems Engineer',
      company: 'Example Labs',
      url: 'https://careers.example.com/jobs/8891'
    });
  });

  it('handles date-only datePosted and detects known platforms from page URL', () => {
    const jsonLd = [
      {
        '@context': 'https://schema.org/',
        '@type': 'https://schema.org/JobPosting',
        title: 'Frontend Lead',
        datePosted: '2026-12-11'
      }
    ];

    const records = parseJsonLdObject(jsonLd, 'https://boards.greenhouse.io/acme/jobs/123');
    expect(records).toHaveLength(1);
    expect(records[0]?.postedAt).toBe('2026-12-11');
    expect(records[0]?.platform).toBe('greenhouse');
    expect(detectPlatformFromUrl('https://acme.myworkdayjobs.com/en-US/jobs')).toBe('workday');
  });
});

describe('Date utilities & freshness classification', () => {
  const nowMs = Date.UTC(2026, 11, 19, 11, 42, 0); // Dec 19, 2026 11:42 UTC

  it('formats posted labels and original date tooltips cleanly', () => {
    const postedIso = '2026-12-14T11:42:00.000Z';
    const label = formatPostedLabel(postedIso, nowMs, 'UTC');
    expect(label).toContain('Dec 14');
    expect(label).toContain('5d ago');

    const tooltip = formatOriginalDateTooltip('2026-08-12T08:00:00.000Z', nowMs, 'UTC');
    expect(tooltip).toBe('Reposted • Orig: Aug 12');
  });

  it('classifies freshness tiers based on user thresholds', () => {
    const thresholds = { freshMaxDays: 3, staleMinDays: 10 };
    expect(classifyFreshness(getAgeInDays('2026-12-17T11:42:00.000Z', nowMs), thresholds)).toBe(
      'fresh'
    );
    expect(classifyFreshness(getAgeInDays('2026-12-16T11:42:00.000Z', nowMs), thresholds)).toBe(
      'fresh'
    );
    expect(classifyFreshness(getAgeInDays('2026-12-14T11:42:00.000Z', nowMs), thresholds)).toBe(
      'aging'
    );
    expect(classifyFreshness(getAgeInDays('2026-12-01T11:42:00.000Z', nowMs), thresholds)).toBe(
      'stale'
    );
  });
});
