import { Router } from 'express';
import {
  systemHealthHandler,
  checkClaudeHandler,
  rescueHandler,
  taskLogsHandler,
  streamTaskLogsHandler,
} from '../controllers/admin.controller';

const router = Router();

router.get('/health', systemHealthHandler);
router.post('/claude/check', checkClaudeHandler);
router.post('/rescue', rescueHandler);
router.get('/tasks/:id/logs', taskLogsHandler);
router.get('/tasks/:id/stream', streamTaskLogsHandler);

export default router;
