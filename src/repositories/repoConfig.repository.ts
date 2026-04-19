import { RepoConfigModel, IRepoConfig, RepoConfigDocument } from '../models/repoConfig.model';

/** Returns the config for a given "owner/repo" string, or null if unconfigured. */
export async function getRepoConfig(repo: string): Promise<RepoConfigDocument | null> {
  return RepoConfigModel.findOne({ repo }).exec();
}

/** Returns all stored repo configurations. */
export async function listRepoConfigs(): Promise<RepoConfigDocument[]> {
  return RepoConfigModel.find().sort({ repo: 1 }).exec();
}

/**
 * Creates or fully replaces the config for a repo (upsert).
 * Returns the saved document.
 */
export async function upsertRepoConfig(data: Partial<IRepoConfig>): Promise<RepoConfigDocument> {
  const { repo, ...rest } = data;
  if (!repo) throw new Error('repo is required');

  return RepoConfigModel.findOneAndUpdate(
    { repo },
    { $set: rest },
    { upsert: true, new: true, runValidators: true },
  ).exec() as Promise<RepoConfigDocument>;
}
