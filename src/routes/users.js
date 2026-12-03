const express = require('express');
const Job = require('../models/Job');
const Collection = require('../models/Collection');
const { requireAuth } = require('../middleware/auth');
const { attachLinkCounts } = require('./collections');

const router = express.Router();

/**
 * GET /api/users/me
 * Returns authenticated user profile, stats, collections, saved jobs, and posted jobs.
 */
router.get('/me', requireAuth, async (req, res) => {
  try {
    const userId = req.user._id;

    const [postedJobs, userCollections, savedJobsRaw] = await Promise.all([
      Job.find({ postedBy: userId })
        .sort({ createdAt: -1 })
        .populate('postedBy', 'name email avatarUrl')
        .populate('collectionId', 'name')
        .lean(),
      Collection.find({ createdBy: userId }).sort({ createdAt: -1 }).lean(),
      Job.find({ _id: { $in: req.user.savedJobs || [] } })
        .sort({ createdAt: -1 })
        .populate('postedBy', 'name email avatarUrl')
        .populate('collectionId', 'name')
        .lean(),
    ]);

    const collections = await attachLinkCounts(userCollections);
    const savedSet = new Set((req.user.savedJobs || []).map((id) => String(id)));

    const savedJobs = savedJobsRaw.map((job) => ({ ...job, isSaved: true }));
    const enrichedPosted = postedJobs.map((job) => ({
      ...job,
      isSaved: savedSet.has(String(job._id)),
    }));

    return res.json({
      user: req.user.toJSON(),
      stats: {
        linksPostedCount: postedJobs.length,
        collectionsCount: collections.length,
        savedLinksCount: savedJobs.length,
      },
      collections,
      savedJobs,
      postedJobs: enrichedPosted,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load profile', details: err.message });
  }
});

/**
 * PATCH /api/users/me
 * Update display name or avatar URL from Settings.
 */
router.patch('/me', requireAuth, async (req, res) => {
  try {
    const { name, avatarUrl } = req.body || {};
    if (typeof name === 'string' && name.trim()) {
      req.user.name = name.trim();
    }
    if (typeof avatarUrl === 'string') {
      req.user.avatarUrl = avatarUrl.trim();
    }
    await req.user.save();
    return res.json({ user: req.user.toJSON() });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update profile', details: err.message });
  }
});

module.exports = router;
