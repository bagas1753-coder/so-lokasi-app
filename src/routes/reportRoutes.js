const express = require('express');
const reportService = require('../services/reportService');
const { AppError } = require('../errors');

function parseId(raw) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError(400, 'ID tidak valid');
  }
  return num;
}

function createReportRoutes(db, authMiddleware) {
  const router = express.Router();
  router.use(authMiddleware.authenticate);
  router.use(authMiddleware.requireRole('master', 'admin', 'staff'));

  router.get('/', (req, res) => {
    const reports = reportService.listReports(db, {
      search: req.query.search || '',
      dateFrom: req.query.dateFrom || '',
      dateTo: req.query.dateTo || '',
    });
    res.json({ reports });
  });

  router.get('/export/all', async (req, res) => {
    const summaryList = reportService.listReports(db, {
      search: req.query.search || '',
      dateFrom: req.query.dateFrom || '',
      dateTo: req.query.dateTo || '',
    });

    if (summaryList.length === 0) {
      throw new AppError(404, 'Tidak ada laporan SO untuk diunduh');
    }

    const fullReports = summaryList.map((item) =>
      reportService.getReportDetail(db, item.sessionId)
    );

    const { buffer, filename } = await reportService.buildAllReportsExcel(fullReports);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  });

  router.get('/:sessionId', (req, res) => {
    const sessionId = parseId(req.params.sessionId);
    const report = reportService.getReportDetail(db, sessionId);
    res.json({ report });
  });

  router.get('/:sessionId/export', async (req, res) => {
    const sessionId = parseId(req.params.sessionId);
    const format = String(req.query.format || 'xlsx').toLowerCase();
    const report = reportService.getReportDetail(db, sessionId);

    if (format === 'csv') {
      const { buffer, filename } = reportService.buildSingleReportCsv(report);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(buffer);
    }

    if (format === 'xlsx') {
      const { buffer, filename } = await reportService.buildSingleReportExcel(report);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(buffer);
    }

    throw new AppError(400, 'Format unduhan harus xlsx atau csv');
  });

  return router;
}

module.exports = { createReportRoutes };
