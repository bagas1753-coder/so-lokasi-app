const express = require('express');
const soService = require('../services/soService');
const { AppError } = require('../errors');

function parseId(raw) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError(400, 'ID tidak valid');
  }
  return num;
}

function createSoRoutes(db, authMiddleware) {
  const router = express.Router();
  router.use(authMiddleware.authenticate);
  router.use(authMiddleware.requireRole('master', 'admin', 'staff'));

  router.get('/locations', (req, res) => {
    const locations = soService.listSoLocations(db, {
      search: req.query.search || '',
      currentUserId: req.user.id,
    });
    res.json({ locations });
  });

  router.post('/locations/:locationId/start', (req, res) => {
    const locationId = parseId(req.params.locationId);
    const session = soService.openOrResumeSession(db, {
      locationId,
      userId: req.user.id,
    });
    res.json({ session });
  });

  router.get('/sessions/:sessionId', (req, res) => {
    const sessionId = parseId(req.params.sessionId);
    const session = soService.getSession(db, {
      sessionId,
      userId: req.user.id,
    });
    res.json({ session });
  });

  router.post('/sessions/:sessionId/scans', (req, res) => {
    const sessionId = parseId(req.params.sessionId);
    const result = soService.addScan(db, {
      sessionId,
      sku: req.body?.sku,
      userId: req.user.id,
    });
    res.status(201).json(result);
  });

  router.delete('/sessions/:sessionId/scans/:scanId', (req, res) => {
    const sessionId = parseId(req.params.sessionId);
    const scanId = parseId(req.params.scanId);
    const result = soService.deleteScan(db, {
      sessionId,
      scanId,
      userId: req.user.id,
    });
    res.json(result);
  });

  router.delete('/sessions/:sessionId/draft', (req, res) => {
    const sessionId = parseId(req.params.sessionId);
    const result = soService.releaseDraftSession(db, {
      sessionId,
      actor: req.user,
    });
    res.json(result);
  });

  router.post('/sessions/:sessionId/finish', (req, res) => {
    const sessionId = parseId(req.params.sessionId);
    const result = soService.finishSession(db, {
      sessionId,
      userId: req.user.id,
    });
    res.json(result);
  });

  return router;
}

module.exports = { createSoRoutes };
