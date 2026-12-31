const express = require('express');
const masterData = require('../services/masterData');
const { AppError } = require('../errors');

function parseId(raw) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError(400, 'ID tidak valid');
  }
  return num;
}

function createMasterRoutes(db, authMiddleware) {
  const router = express.Router();
  router.use(authMiddleware.authenticate);
  router.use(authMiddleware.requireRole('master', 'admin'));

  router.post('/preview', (req, res) => {
    const parsed = masterData.parseSkuInput(req.body?.skus ?? '');
    res.json({
      uniqueCount: parsed.skus.length,
      totalNonEmpty: parsed.totalNonEmpty,
      duplicateInInput: parsed.duplicateInInput,
      sample: parsed.skus.slice(0, 20),
    });
  });

  router.get('/locations', async (req, res) => {
    const locations = await masterData.listMasterLocations(db, req.query.search || '');
    res.json({ locations });
  });

  router.post('/locations', async (req, res) => {
    const result = await masterData.saveLocationSkus(db, {
      locationCode: req.body?.locationCode,
      rawSkus: req.body?.skus,
      userId: req.user.id,
    });
    res.status(201).json(result);
  });

  router.get('/locations/:id', async (req, res) => {
    const locationId = parseId(req.params.id);
    const detail = await masterData.getLocationDetail(db, locationId, req.query.search || '');
    res.json(detail);
  });

  router.delete('/locations/:id/skus/:skuId', async (req, res) => {
    const locationId = parseId(req.params.id);
    const skuId = parseId(req.params.skuId);
    const result = await masterData.deleteLocationSku(db, locationId, skuId);
    res.json(result);
  });

  router.put('/locations/:id/skus/:skuId', async (req, res) => {
    const locationId = parseId(req.params.id);
    const skuId = parseId(req.params.skuId);
    const result = await masterData.updateLocationSku(db, locationId, skuId, req.body?.sku);
    res.json(result);
  });

  router.delete('/locations/:id', async (req, res) => {
    const locationId = parseId(req.params.id);
    const result = await masterData.deleteLocation(db, locationId);
    res.json(result);
  });

  return router;
}

module.exports = { createMasterRoutes };
