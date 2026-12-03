const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createApp } = require('../src/app');
const { connectDB } = require('../src/config/db');
const { inferCompanyFromUrl, inferTitleFromUrl, scrapeJobMetadata } = require('../src/services/scraper');

let mongoServer;
let app;
let mockSiteServer;
let mockSiteUrl;

describe('JobLink Backend API & Scraper', () => {
  before(async () => {
    mongoServer = await MongoMemoryServer.create({
      binary: {
        downloadDir: path.join(__dirname, '../.mongodb-binaries'),
      },
      instance: {
        launchTimeout: 30000,
      },
    });
    await connectDB(mongoServer.getUri());
    app = createApp();

    // Local mock server simulating job sites (OG tags, JSON-LD, and 403 block)
    mockSiteServer = http.createServer((req, res) => {
      if (req.url === '/og-job') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <!doctype html>
          <html>
            <head>
              <title>Senior Flutter Engineer - Acme Corp</title>
              <meta property="og:title" content="Senior Flutter Engineer | Acme Corp" />
              <meta property="og:site_name" content="Acme Corp" />
              <meta property="og:image" content="/assets/logo.png" />
              <link rel="icon" href="/favicon.ico" />
            </head>
            <body><h1>Senior Flutter Engineer</h1></body>
          </html>
        `);
        return;
      }

      if (req.url === '/jsonld-job') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`
          <!doctype html>
          <html>
            <head>
              <title>Careers Portal</title>
              <script type="application/ld+json">
                {
                  "@context": "https://schema.org/",
                  "@type": "JobPosting",
                  "title": "Staff Backend Engineer",
                  "hiringOrganization": {
                    "@type": "Organization",
                    "name": "Nebula Labs",
                    "logo": "https://cdn.example.com/nebula.png"
                  }
                }
              </script>
            </head>
            <body></body>
          </html>
        `);
        return;
      }

      if (req.url === '/jobs/principal-architect-991234') {
        res.writeHead(403, { 'Content-Type': 'text/html' });
        res.end('Forbidden');
        return;
      }

      if (req.url.startsWith('/google/tokeninfo')) {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        if (parsed.searchParams.get('id_token') === 'valid-google-id-token') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              sub: 'g-12345',
              email: 'bob.google@gmail.com',
              email_verified: true,
              name: 'Bob Google',
              picture: 'https://lh3.googleusercontent.com/a/bob',
            })
          );
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error_description: 'Invalid Value' }));
        return;
      }

      if (req.url === '/google/userinfo') {
        if (req.headers.authorization === 'Bearer valid-google-access-token') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              sub: 'g-web-99',
              email: 'web.google@gmail.com',
              email_verified: true,
              name: 'Web Google User',
              picture: 'https://lh3.googleusercontent.com/a/web',
            })
          );
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise((resolve) => mockSiteServer.listen(0, '127.0.0.1', resolve));
    const addr = mockSiteServer.address();
    mockSiteUrl = `http://127.0.0.1:${addr.port}`;
    process.env.GOOGLE_TOKENINFO_URL = `${mockSiteUrl}/google/tokeninfo`;
    process.env.GOOGLE_USERINFO_URL = `${mockSiteUrl}/google/userinfo`;
  });

  after(async () => {
    if (mockSiteServer) {
      await new Promise((resolve) => mockSiteServer.close(resolve));
    }
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  it('infers clean company names and titles from URLs as fallbacks', () => {
    assert.equal(inferCompanyFromUrl(new URL('https://careers.microsoft.com/us/en/job/123')), 'Microsoft');
    assert.equal(inferCompanyFromUrl(new URL('https://boards.greenhouse.io/stripe/jobs/555')), 'Stripe');
    assert.equal(inferCompanyFromUrl(new URL('https://jobs.lever.co/figma/abc-123')), 'Figma');
    assert.equal(
      inferTitleFromUrl(new URL('https://careers.microsoft.com/jobs/senior-cloud-engineer-123456'), 'Microsoft'),
      'Senior Cloud Engineer'
    );
  });

  it('scrapes Open Graph, JSON-LD, and handles blocked sites gracefully', async () => {
    const ogMeta = await scrapeJobMetadata(`${mockSiteUrl}/og-job`);
    assert.equal(ogMeta.title, 'Senior Flutter Engineer');
    assert.equal(ogMeta.company, 'Acme Corp');
    assert.equal(ogMeta.companyLogo, `${mockSiteUrl}/favicon.ico`);
    assert.equal(ogMeta.scraped, true);

    const ldMeta = await scrapeJobMetadata(`${mockSiteUrl}/jsonld-job`);
    assert.equal(ldMeta.title, 'Staff Backend Engineer');
    assert.equal(ldMeta.company, 'Nebula Labs');
    assert.equal(ldMeta.companyLogo, 'https://cdn.example.com/nebula.png');
    assert.equal(ldMeta.scraped, true);

    const blockedMeta = await scrapeJobMetadata(`${mockSiteUrl}/jobs/principal-architect-991234`);
    assert.equal(blockedMeta.title, 'Principal Architect');
    assert.equal(blockedMeta.scraped, false);
  });

  it('GET /api/health returns ok', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
  });

  it('handles register, login, google auth, collections, jobs, search/sort, save, and profile', async () => {
    // 1. Register
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Alice Dev',
      email: 'alice@example.com',
      password: 'password123',
    });
    assert.equal(regRes.status, 201);
    assert.ok(regRes.body.token);
    assert.equal(regRes.body.user.email, 'alice@example.com');
    const token = regRes.body.token;

    // Duplicate registration rejected
    const dupRes = await request(app).post('/api/auth/register').send({
      name: 'Alice Duplicate',
      email: 'alice@example.com',
      password: 'password123',
    });
    assert.equal(dupRes.status, 409);

    // 2. Login
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'alice@example.com',
      password: 'password123',
    });
    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.body.token);

    // 3. Google Sign-In (rejects missing token, accepts verified idToken & accessToken)
    const missingTokenGoogleRes = await request(app)
      .post('/api/auth/google')
      .send({ email: 'spoof@gmail.com', name: 'Spoof' });
    assert.equal(missingTokenGoogleRes.status, 400);

    const googleRes = await request(app).post('/api/auth/google').send({
      idToken: 'valid-google-id-token',
    });
    assert.equal(googleRes.status, 200);
    assert.ok(googleRes.body.token);
    assert.equal(googleRes.body.user.authProvider, 'google');
    assert.equal(googleRes.body.user.email, 'bob.google@gmail.com');
    assert.equal(
      googleRes.body.user.avatarUrl,
      'https://lh3.googleusercontent.com/a/bob'
    );
    const bobToken = googleRes.body.token;

    const googleWebRes = await request(app).post('/api/auth/google').send({
      accessToken: 'valid-google-access-token',
    });
    assert.equal(googleWebRes.status, 200);
    assert.equal(googleWebRes.body.user.email, 'web.google@gmail.com');

    // 4. Create Collections
    const colRes1 = await request(app)
      .post('/api/collections')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Acme Jobs' });
    assert.equal(colRes1.status, 201);
    assert.equal(colRes1.body.collection.name, 'Acme Jobs');
    const acmeColId = colRes1.body.collection._id;

    const colRes2 = await request(app)
      .post('/api/collections')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Nebula Roles' });
    assert.equal(colRes2.status, 201);

    // 5. Create Jobs via auto-scraper
    const job1Res = await request(app)
      .post('/api/jobs')
      .set('Authorization', `Bearer ${token}`)
      .send({ url: `${mockSiteUrl}/og-job`, collectionId: acmeColId });
    assert.equal(job1Res.status, 201);
    assert.equal(job1Res.body.job.title, 'Senior Flutter Engineer');
    assert.equal(job1Res.body.job.company, 'Acme Corp');
    assert.equal(job1Res.body.job.collectionId._id, acmeColId);

    const job2Res = await request(app)
      .post('/api/jobs')
      .set('Authorization', `Bearer ${token}`)
      .send({ url: `${mockSiteUrl}/jsonld-job` });
    assert.equal(job2Res.status, 201);
    assert.equal(job2Res.body.job.title, 'Staff Backend Engineer');
    assert.equal(job2Res.body.job.company, 'Nebula Labs');
    const job2Id = job2Res.body.job._id;

    // 6. GET /api/jobs with search & sort
    const newestRes = await request(app).get('/api/jobs?sort=newest');
    assert.equal(newestRes.status, 200);
    assert.equal(newestRes.body.jobs.length, 2);
    assert.equal(newestRes.body.jobs[0].company, 'Nebula Labs');

    const companyRes = await request(app).get('/api/jobs?sort=company');
    assert.equal(companyRes.status, 200);
    assert.equal(companyRes.body.jobs[0].company, 'Acme Corp');

    const searchRes = await request(app).get('/api/jobs?search=Flutter');
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.jobs.length, 1);
    assert.equal(searchRes.body.jobs[0].title, 'Senior Flutter Engineer');

    // 7. Save/bookmark job
    const saveRes = await request(app)
      .post(`/api/jobs/${job2Id}/save`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.body.saved, true);
    assert.equal(saveRes.body.savedLinksCount, 1);

    // 8. Collection list & details
    const colsListRes = await request(app).get('/api/collections');
    assert.equal(colsListRes.status, 200);
    const acmeEntry = colsListRes.body.collections.find((c) => c._id === acmeColId);
    assert.equal(acmeEntry.linkCount, 1);

    const colDetailRes = await request(app).get(`/api/collections/${acmeColId}`);
    assert.equal(colDetailRes.status, 200);
    assert.equal(colDetailRes.body.collection.linkCount, 1);
    assert.equal(colDetailRes.body.jobs.length, 1);
    assert.equal(colDetailRes.body.jobs[0].title, 'Senior Flutter Engineer');

    // 9. Profile /api/users/me
    const profileRes = await request(app)
      .get('/api/users/me')
      .set('Authorization', `Bearer ${token}`);
    assert.equal(profileRes.status, 200);
    assert.equal(profileRes.body.stats.linksPostedCount, 2);
    assert.equal(profileRes.body.stats.collectionsCount, 2);
    assert.equal(profileRes.body.stats.savedLinksCount, 1);
    assert.equal(profileRes.body.collections.length, 2);
    assert.equal(profileRes.body.savedJobs.length, 1);

    // 10. Delete job (non-owner gets 403, owner gets 200 and cleans savedJobs)
    const forbidDeleteRes = await request(app)
      .delete(`/api/jobs/${job2Id}`)
      .set('Authorization', `Bearer ${bobToken}`);
    assert.equal(forbidDeleteRes.status, 403);

    const ownerDeleteRes = await request(app)
      .delete(`/api/jobs/${job2Id}`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(ownerDeleteRes.status, 200);
    assert.equal(ownerDeleteRes.body.deleted, true);

    const afterDeleteProfileRes = await request(app)
      .get('/api/users/me')
      .set('Authorization', `Bearer ${token}`);
    assert.equal(afterDeleteProfileRes.body.stats.linksPostedCount, 1);
    assert.equal(afterDeleteProfileRes.body.stats.savedLinksCount, 0);
  });
});
