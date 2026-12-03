const express = require('express');
const mongoose = require('mongoose');
const Job = require('../models/Job');
const User = require('../models/User');
const Collection = require('../models/Collection');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { scrapeJobMetadata } = require('../services/scraper');

const router = express.Router();

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * GET /api/jobs?search=&sort=newest|company&collectionId=
 */
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { search = '', sort = 'newest', collectionId } = req.query;
    const filter = {};

    if (search && String(search).trim()) {
      const pattern = new RegExp(escapeRegex(String(search).trim()), 'i');
      filter.$or = [{ title: pattern }, { company: pattern }, { url: pattern }];
    }

    if (collectionId) {
      if (!mongoose.Types.ObjectId.isValid(String(collectionId))) {
        return res.status(400).json({ error: 'Invalid collectionId' });
      }
      filter.collectionId = collectionId;
    }

    const sortSpec =
      String(sort).toLowerCase() === 'company'
        ? { company: 1, createdAt: -1 }
        : { createdAt: -1 };

    const jobs = await Job.find(filter)
      .sort(sortSpec)
      .populate('postedBy', 'name email avatarUrl')
      .populate('collectionId', 'name')
      .lean();

    const savedSet = new Set(
      (req.user && Array.isArray(req.user.savedJobs) ? req.user.savedJobs : []).map((id) =>
        String(id)
      )
    );

    const enriched = jobs.map((job) => ({
      ...job,
      isSaved: savedSet.has(String(job._id)),
    }));

    return res.json({ jobs: enriched, count: enriched.length });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch jobs', details: err.message });
  }
});

/**
 * POST /api/jobs
 * Accepts { url, collectionId } and auto-scrapes metadata.
 */
router.post('/', requireAuth, async (req, res) => {
  try {
    const { url, collectionId } = req.body || {};
    if (!url || !String(url).trim()) {
      return res.status(400).json({ error: 'Job URL is required' });
    }

    let validCollectionId = null;
    if (collectionId) {
      if (!mongoose.Types.ObjectId.isValid(String(collectionId))) {
        return res.status(400).json({ error: 'Invalid collectionId' });
      }
      const collection = await Collection.findById(collectionId);
      if (!collection) {
        return res.status(404).json({ error: 'Collection not found' });
      }
      validCollectionId = collection._id;
    }

    let metadata;
    try {
      metadata = await scrapeJobMetadata(url);
    } catch (validationErr) {
      return res.status(400).json({ error: validationErr.message });
    }

    const job = await Job.create({
      url: metadata.url,
      title: metadata.title,
      company: metadata.company,
      companyLogo: metadata.companyLogo,
      postedBy: req.user._id,
      collectionId: validCollectionId,
    });

    const populated = await Job.findById(job._id)
      .populate('postedBy', 'name email avatarUrl')
      .populate('collectionId', 'name')
      .lean();

    return res.status(201).json({
      job: {
        ...populated,
        isSaved: false,
      },
      scraped: metadata.scraped,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create job listing', details: err.message });
  }
});

/**
 * POST /api/jobs/:id/save
 * Toggle saving a job link in the authenticated user's Saved Links.
 */
router.post('/:id/save', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid job id' });
    }

    const job = await Job.findById(id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    const existingIdx = req.user.savedJobs.findIndex((savedId) => String(savedId) === id);
    let saved;
    if (existingIdx >= 0) {
      req.user.savedJobs.splice(existingIdx, 1);
      saved = false;
    } else {
      req.user.savedJobs.push(job._id);
      saved = true;
    }

    await req.user.save();
    return res.json({ saved, savedLinksCount: req.user.savedJobs.length });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to toggle saved job', details: err.message });
  }
});

/**
 * DELETE /api/jobs/:id
 */
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid job id' });
    }

    const job = await Job.findById(id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found' });
    }

    if (String(job.postedBy) !== String(req.user._id)) {
      return res.status(403).json({ error: 'You can only delete jobs you posted' });
    }

    await User.updateMany(
      { savedJobs: job._id },
      { $pull: { savedJobs: job._id } }
    );
    await job.deleteOne();
    return res.json({ deleted: true, id });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete job', details: err.message });
  }
});

module.exports = router;
