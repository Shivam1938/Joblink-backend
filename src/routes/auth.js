const express = require('express');
const bcrypt = require('bcryptjs');
const axios = require('axios');
const { OAuth2Client } = require('google-auth-library');
const User = require('../models/User');
const { signToken } = require('../middleware/auth');

const router = express.Router();
const googleClient = new OAuth2Client();

function getAllowedGoogleAudiences() {
  const raw = process.env.GOOGLE_CLIENT_ID || '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('your_google_'));
}

async function verifyGoogleCredentials({ idToken, accessToken }) {
  if (idToken) {
    if (process.env.GOOGLE_TOKENINFO_URL) {
      const res = await axios.get(
        `${process.env.GOOGLE_TOKENINFO_URL}?id_token=${encodeURIComponent(idToken)}`,
        { timeout: 5000 }
      );
      return res.data;
    }

    const audiences = getAllowedGoogleAudiences();
    const ticket = await googleClient.verifyIdToken({
      idToken,
      ...(audiences.length > 0 ? { audience: audiences } : {}),
    });
    return ticket.getPayload();
  }

  if (accessToken) {
    const userInfoUrl =
      process.env.GOOGLE_USERINFO_URL ||
      'https://www.googleapis.com/oauth2/v3/userinfo';
    const res = await axios.get(userInfoUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 5000,
    });
    return res.data;
  }

  return null;
}

/**
 * POST /api/auth/register
 */
router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const displayName =
      name && String(name).trim()
        ? String(name).trim()
        : normalizedEmail.split('@')[0];

    const passwordHash = await bcrypt.hash(String(password), 10);
    const user = await User.create({
      name: displayName,
      email: normalizedEmail,
      passwordHash,
      authProvider: 'local',
    });

    const token = signToken(user._id);
    return res.status(201).json({ token, user });
  } catch (err) {
    return res.status(500).json({ error: 'Registration failed', details: err.message });
  }
});

/**
 * POST /api/auth/login
 */
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });
    if (!user || !user.passwordHash) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const valid = await bcrypt.compare(String(password), user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = signToken(user._id);
    return res.json({ token, user });
  } catch (err) {
    return res.status(500).json({ error: 'Login failed', details: err.message });
  }
});

/**
 * POST /api/auth/google
 * Verifies a real Google idToken (Android/iOS) or accessToken (Web).
 */
router.post('/google', async (req, res) => {
  try {
    const { idToken, accessToken } = req.body || {};
    if (!idToken && !accessToken) {
      return res
        .status(400)
        .json({ error: 'Google idToken or accessToken is required' });
    }

    let payload;
    try {
      payload = await verifyGoogleCredentials({ idToken, accessToken });
    } catch (_err) {
      return res.status(401).json({ error: 'Invalid or expired Google token' });
    }

    if (!payload || !payload.email || payload.email_verified === false) {
      return res.status(401).json({ error: 'Verified Google email is required' });
    }

    const normalizedEmail = String(payload.email).trim().toLowerCase();
    const googleId = payload.sub ? String(payload.sub) : null;
    const googleName = payload.name ? String(payload.name).trim() : '';
    const googleAvatar = payload.picture ? String(payload.picture).trim() : '';

    let user = await User.findOne({ email: normalizedEmail });

    if (!user) {
      user = await User.create({
        name: googleName || normalizedEmail.split('@')[0],
        email: normalizedEmail,
        googleId,
        avatarUrl: googleAvatar,
        authProvider: 'google',
      });
    } else {
      let updated = false;
      if (googleId && !user.googleId) {
        user.googleId = googleId;
        updated = true;
      }
      if (googleAvatar && user.avatarUrl !== googleAvatar) {
        user.avatarUrl = googleAvatar;
        updated = true;
      }
      if (googleName && !user.name) {
        user.name = googleName;
        updated = true;
      }
      if (updated) {
        await user.save();
      }
    }

    const token = signToken(user._id);
    return res.json({ token, user });
  } catch (err) {
    return res.status(500).json({ error: 'Google authentication failed', details: err.message });
  }
});

module.exports = router;
