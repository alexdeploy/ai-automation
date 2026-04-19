import mongoose, { Document, Schema, Types } from 'mongoose';

export type TaskStatus = 'pending' | 'in_progress' | 'done' | 'failed';

export interface ITaskLog {
  timestamp: Date;
  level: 'info' | 'warn' | 'error';
  message: string;
  /** Optional structured payload (stdout/stderr excerpts, error objects, etc.) */
  meta?: Record<string, unknown>;
}

export interface ITaskResult {
  prUrl?: string;
  commitSha?: string;
  branch?: string;
}

export interface ITask {
  _id: Types.ObjectId;
  /** GitHub "owner/repo" identifier */
  repo: string;
  title: string;
  description: string;
  status: TaskStatus;
  /** Higher number = higher priority */
  priority: number;
  attempts: number;
  maxAttempts: number;
  scheduledAt: Date;
  logs: ITaskLog[];
  result?: ITaskResult;
  createdAt: Date;
  updatedAt: Date;
}

export type TaskDocument = ITask & Document;

const TaskLogSchema = new Schema<ITaskLog>(
  {
    timestamp: { type: Date, required: true, default: () => new Date() },
    level: { type: String, enum: ['info', 'warn', 'error'], required: true },
    message: { type: String, required: true },
    meta: { type: Schema.Types.Mixed },
  },
  { _id: false },
);

const TaskResultSchema = new Schema<ITaskResult>(
  {
    prUrl: String,
    commitSha: String,
    branch: String,
  },
  { _id: false },
);

const TaskSchema = new Schema<ITask>(
  {
    repo: {
      type: String,
      required: true,
      validate: {
        validator: (v: string) => /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(v),
        message: 'repo must be in "owner/repo" format',
      },
    },
    title: { type: String, required: true, maxlength: 200 },
    description: { type: String, required: true, maxlength: 10_000 },
    status: {
      type: String,
      enum: ['pending', 'in_progress', 'done', 'failed'],
      required: true,
      default: 'pending',
    },
    priority: { type: Number, required: true, default: 0 },
    attempts: { type: Number, required: true, default: 0 },
    maxAttempts: { type: Number, required: true, default: 3 },
    scheduledAt: { type: Date, required: true, default: () => new Date() },
    logs: { type: [TaskLogSchema], default: [] },
    result: { type: TaskResultSchema },
  },
  { timestamps: true },
);

// Compound index used by the scheduler's priority-ordered fetch query
TaskSchema.index({ status: 1, scheduledAt: 1, priority: -1, createdAt: 1 });

export const TaskModel = mongoose.model<ITask>('Task', TaskSchema);
