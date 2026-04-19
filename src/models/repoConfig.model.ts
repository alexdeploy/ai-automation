import mongoose, { Document, Schema, Types } from 'mongoose';

export interface IRepoConfig {
  _id: Types.ObjectId;
  /** GitHub "owner/repo" identifier — unique key */
  repo: string;
  /** Branch that PRs will target */
  baseBranch: string;
  /** Shell command to run tests (e.g. "npm test") */
  testCommand: string;
  /** Shell command to run the linter (e.g. "npm run lint") */
  lintCommand: string;
  /** Relative path inside the repo where .claude workflows live */
  claudeConfigPath: string;
  createdAt: Date;
  updatedAt: Date;
}

export type RepoConfigDocument = IRepoConfig & Document;

const RepoConfigSchema = new Schema<IRepoConfig>(
  {
    repo: {
      type: String,
      required: true,
      unique: true,
      validate: {
        validator: (v: string) => /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(v),
        message: 'repo must be in "owner/repo" format',
      },
    },
    baseBranch: { type: String, required: true, default: 'main' },
    testCommand: { type: String, required: true },
    lintCommand: { type: String, required: true },
    claudeConfigPath: { type: String, required: true, default: '.claude' },
  },
  { timestamps: true },
);

export const RepoConfigModel = mongoose.model<IRepoConfig>('RepoConfig', RepoConfigSchema);
