import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  bigserial,
  real,
  boolean,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const userSettings = pgTable("user_settings", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  data: jsonb("data").notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const uploads = pgTable(
  "uploads",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    received: bigint("received", { mode: "number" }).notNull().default(0),
    mime: text("mime").notNull().default(""),
    status: text("status").notNull().default("uploading"), // uploading | complete | canceled | failed
    tmpPath: text("tmp_path").notNull(),
    videoId: uuid("video_id"),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("uploads_user_idx").on(t.userId)],
);

export const sourceVideos = pgTable(
  "source_videos",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    origin: text("origin").notNull().default("upload"), // upload | url
    originUrl: text("origin_url"),
    platform: text("platform"),
    filePath: text("file_path"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    durationSec: real("duration_sec"),
    width: integer("width"),
    height: integer("height"),
    fps: real("fps"),
    videoCodec: text("video_codec"),
    audioCodec: text("audio_codec"),
    audioTracks: integer("audio_tracks").default(0),
    container: text("container"),
    thumbPath: text("thumb_path"),
    status: text("status").notNull().default("ready"), // ready | pending_fetch | failed
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("videos_user_idx").on(t.userId)],
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    sourceVideoId: uuid("source_video_id").notNull().references(() => sourceVideos.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    status: text("status").notNull().default("draft"), // draft | queued | processing | completed | failed | canceled
    settings: jsonb("settings").notNull().default({}),
    sources: jsonb("sources").notNull().default({}),
    chatSource: text("chat_source"),
    chatMessagesCount: integer("chat_messages_count").notNull().default(0),
    momentsCount: integer("moments_count").notNull().default(0),
    clipsCount: integer("clips_count").notNull().default(0),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("projects_user_idx").on(t.userId), index("projects_video_idx").on(t.sourceVideoId)],
);

export const processingJobs = pgTable(
  "processing_jobs",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    clipId: uuid("clip_id"),
    type: text("type").notNull(), // analyze | render_clip
    status: text("status").notNull().default("queued"), // queued | running | done | failed | canceled
    stage: text("stage"),
    progress: real("progress").notNull().default(0),
    stages: jsonb("stages").notNull().default({}),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    error: text("error"),
    errorCode: text("error_code"),
    dedupeKey: text("dedupe_key"),
    payload: jsonb("payload").notNull().default({}),
    lockedBy: text("locked_by"),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("jobs_status_idx").on(t.status, t.runAfter),
    index("jobs_project_idx").on(t.projectId),
    uniqueIndex("jobs_dedupe_active_idx")
      .on(t.dedupeKey)
      .where(sql`${t.status} in ('queued','running')`),
  ],
);

export const analysisSegments = pgTable(
  "analysis_segments",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // transcript | window | signal | vad
    startSec: real("start_sec").notNull(),
    endSec: real("end_sec").notNull(),
    text: text("text"),
    data: jsonb("data").notNull().default({}),
  },
  (t) => [index("segments_project_kind_idx").on(t.projectId, t.kind, t.startSec)],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    tSec: real("t_sec").notNull(),
    userName: text("user_name").notNull(),
    text: text("text").notNull(),
  },
  (t) => [index("chat_project_time_idx").on(t.projectId, t.tSec)],
);

export const detectedMoments = pgTable(
  "detected_moments",
  {
    id: id(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    startSec: real("start_sec").notNull(),
    endSec: real("end_sec").notNull(),
    peakSec: real("peak_sec").notNull(),
    score: integer("score").notNull(),
    funny: real("funny").notNull().default(0),
    interesting: real("interesting").notNull().default(0),
    emotional: real("emotional").notNull().default(0),
    surprise: real("surprise").notNull().default(0),
    chat: real("chat").notNull().default(0),
    laughter: real("laughter").notNull().default(0),
    context: real("context").notNull().default(0),
    standalone: real("standalone").notNull().default(0),
    category: text("category").notNull().default("interesting"),
    title: text("title").notNull().default(""),
    description: text("description").notNull().default(""),
    reason: text("reason").notNull().default(""),
    signals: jsonb("signals").notNull().default({}),
    status: text("status").notNull().default("selected"), // selected | rejected
    createdAt: createdAt(),
  },
  (t) => [index("moments_project_idx").on(t.projectId, t.score)],
);

export const generatedClips = pgTable(
  "generated_clips",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    momentId: uuid("moment_id").references(() => detectedMoments.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    reason: text("reason").notNull().default(""),
    category: text("category").notNull().default("interesting"),
    startSec: real("start_sec").notNull(),
    endSec: real("end_sec").notNull(),
    peakSec: real("peak_sec").notNull().default(0),
    score: integer("score").notNull().default(0),
    funny: real("funny").notNull().default(0),
    emotional: real("emotional").notNull().default(0),
    chatActivity: real("chat_activity"),
    status: text("status").notNull().default("pending"), // pending | rendering | ready | failed
    error: text("error"),
    settings: jsonb("settings").notNull().default({}),
    currentVersionId: uuid("current_version_id"),
    autoVersionId: uuid("auto_version_id"),
    createdAt: createdAt(),
  },
  (t) => [index("clips_project_idx").on(t.projectId), index("clips_user_idx").on(t.userId)],
);

export const clipVersions = pgTable(
  "clip_versions",
  {
    id: id(),
    clipId: uuid("clip_id").notNull().references(() => generatedClips.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    kind: text("kind").notNull().default("auto"), // auto | edited
    status: text("status").notNull().default("rendering"), // rendering | ready | failed
    filePath: text("file_path"),
    thumbPath: text("thumb_path"),
    durationSec: real("duration_sec"),
    startSec: real("start_sec").notNull(),
    endSec: real("end_sec").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    params: jsonb("params").notNull().default({}),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("versions_clip_idx").on(t.clipId)],
);

export const subtitles = pgTable(
  "subtitles",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    clipId: uuid("clip_id").notNull().references(() => generatedClips.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    startSec: real("start_sec").notNull(), // time in the SOURCE video
    endSec: real("end_sec").notNull(),
    text: text("text").notNull(),
    edited: boolean("edited").notNull().default(false),
  },
  (t) => [index("subtitles_clip_idx").on(t.clipId, t.idx)],
);
