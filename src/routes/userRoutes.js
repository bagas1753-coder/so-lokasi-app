const express = require('express');
const userService = require('../services/userService');
const { AppError } = require('../errors');

function parseId(raw) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError(400, 'ID tidak valid');
  }
  return num;
}

function createUserRoutes(db, authMiddleware) {
  const router = express.Router();
  router.use(authMiddleware.authenticate);
  router.use(authMiddleware.requireRole('master', 'admin'));

  router.get('/', async (_req, res) => {
    res.json({ users: await userService.listUsers(db) });
  });

  router.post('/', async (req, res) => {
    const user = await userService.createUser(db, {
      username: req.body?.username,
      password: req.body?.password,
      role: req.body?.role,
    });
    res.status(201).json({ user });
  });

  router.put('/:id', async (req, res) => {
    const userId = parseId(req.params.id);
    const user = await userService.updateUser(db, {
      userId,
      password: req.body?.password,
      role: req.body?.role,
      actor: req.user,
    });
    res.json({ user });
  });

  router.delete('/:id', async (req, res) => {
    const userId = parseId(req.params.id);
    const result = await userService.deleteUser(db, { userId, actor: req.user });
    res.json(result);
  });

  return router;
}

module.exports = { createUserRoutes };
