const express = require('express');
const mongoose = require('mongoose');
const Collection = require('../models/Collection');
const Job = require('../models/Job');
const { requireAuth, optionalAuth } = require('../middleware/auth');

const router = express.Router();

/**
 * Helper to attach linkCount to an array of collection docs.
 */
async function attachLinkCounts(collections) {
  if (!collections.length) return [];
  const ids = collections.map((c) => c._id);
  const counts = await Job.aggregate([
    { $match: { collectionId: { $in: ids } } },
    { $group: { _id: '$collectionId', count: { $sum: 1 } } },
  ]);
  const countMap = new Map(counts.map((item) => [String(item._id), item.count]));

  return collections.map((c) => ({
    ...c,
    linkCount: countMap.get(String(c._id)) || 0,
  }));
}

/**
 * GET /api/collections
 * Optional ?mine=true filters to the authenticated user's collections.
 */
router.get('/', optionalAuth, async (req, res) => {
  try {
    const filter = {};
    if (req.query.mine === 'true' && req.user) {
      filter.createdBy = req.user._id;
    }

    const collections = await Collection.find(filter)
      .sort({ createdAt: -1 })
      .populate('createdBy', 'name email')
      .lean();

    const enriched = await attachLinkCounts(collections);
    return res.json({ collections: enriched, count: enriched.length });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch collections', details: err.message });
  }
});

/**
 * POST /api/collections
 */
router.post('/', requireAuth, async (req, res) => {
  try {
    const { name } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Collection name is required' });
    }

    const trimmedName = String(name).trim();
    const collection = await Collection.create({
      name: trimmedName,
      createdBy: req.user._id,
    });

    const populated = await Collection.findById(collection._id)
      .populate('createdBy', 'name email')
      .lean();

    return res.status(201).json({
      collection: {
        ...populated,
        linkCount: 0,
      },
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to create collection', details: err.message });
  }
});

/**
 * GET /api/collections/:id
 */
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid collection id' });
    }

    const collection = await Collection.findById(id)
      .populate('createdBy', 'name email')
      .lean();

    if (!collection) {
      return res.status(404).json({ error: 'Collection not found' });
    }

    const jobs = await Job.find({ collectionId: collection._id })
      .sort({ createdAt: -1 })
      .populate('postedBy', 'name email avatarUrl')
      .populate('collectionId', 'name')
      .lean();

    const savedSet = new Set(
      (req.user && Array.isArray(req.user.savedJobs) ? req.user.savedJobs : []).map((sid) =>
        String(sid)
      )
    );

    const enrichedJobs = jobs.map((job) => ({
      ...job,
      isSaved: savedSet.has(String(job._id)),
    }));

    return res.json({
      collection: {
        ...collection,
        linkCount: enrichedJobs.length,
      },
      jobs: enrichedJobs,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch collection details', details: err.message });
  }
});

module.exports = { router, attachLinkCounts };
