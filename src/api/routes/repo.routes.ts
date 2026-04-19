import { Router } from 'express';
import {
  listReposHandler,
  getRepoHandler,
  upsertRepoConfigHandler,
} from '../controllers/repo.controller';

const router = Router();

router.get('/', listReposHandler);
router.post('/config', upsertRepoConfigHandler);
router.get('/:owner/:repo', getRepoHandler);

export default router;
