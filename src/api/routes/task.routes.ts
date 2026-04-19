import { Router } from 'express';
import {
  createTaskHandler,
  listTasksHandler,
  runTaskHandler,
  retryTaskHandler,
  getTaskHandler,
} from '../controllers/task.controller';

const router = Router();

router.post('/', createTaskHandler);
router.get('/', listTasksHandler);
router.get('/:id', getTaskHandler);
router.post('/:id/run', runTaskHandler);
router.post('/:id/retry', retryTaskHandler);

export default router;
