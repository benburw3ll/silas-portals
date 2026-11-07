// The plugin SDK. Contracts (manifest, actions, events) are plain data with zod schemas and no
// Node imports, so widget UIs import the same contracts the server implements.
export {
  ActionError,
  DEFAULT_ACTION_TIMEOUT_MS,
  defineAction,
  implement,
  type ActionContract,
  type ActionImpl,
} from './action.ts'
export {
  ALERT_BUTTON_ID,
  ALERT_PHOTO_TYPES,
  ALERT_STATUSES,
  DEFAULT_ALERT_BUTTON_TIMEOUT_MS,
  defineAlert,
  MAX_ALERT_PHOTO_BYTES,
  type AlertAnswer,
  type AlertButton,
  type AlertDef,
  type AlertMessage,
  type AlertPhotoType,
  type AlertPress,
  type AlertStatus,
  type PluginAlerts,
} from './alert.ts'
export {
  AI_EFFORTS,
  AI_DOCUMENT_TYPES,
  AI_IMAGE_TYPES,
  MAX_AI_DOCUMENT_BYTES,
  type AiDocumentType,
  AI_MODELS,
  type AiContent,
  type AiEffort,
  type AiImageType,
  type AiJsonReply,
  type AiMessage,
  type AiModel,
  type AiReply,
  type AiRequest,
  type AiUsage,
  type AiUsageStatus,
  type PluginAi,
} from './ai.ts'
export {
  AUTOMATION_DAYS,
  AutomationAction,
  AutomationChoices,
  AutomationCondition,
  AutomationParam,
  AutomationSpec,
  AutomationTrigger,
  CLOCK_TIME,
  CONDITION_OPS,
  COOLDOWN_SECONDS,
  defineAutomation,
  isParamRef,
  MAX_AUTOMATION_ALERT_CHARS,
  MAX_AUTOMATION_INPUT_CHARS,
  MAX_AUTOMATION_ITEMS,
  MAX_RUNS_PER_HOUR,
  MAX_SUN_OFFSET_MINUTES,
  PARAM_NAME,
  ParamRef,
  paramRefs,
  paramValue,
  specNames,
  type AutomationDay,
  type AutomationDef,
  type ConditionOp,
} from './automation.ts'
export {
  BLOB_ID,
  BLOB_TYPES,
  blobExtension,
  blobTypesMessage,
  IMAGE_BLOB_TYPES,
  isImageBlobType,
  MAX_BLOB_BYTES,
  sniffBlobType,
  sniffImageType,
  type BlobInfo,
  type BlobPutOptions,
  type BlobType,
  type ImageBlobType,
  type PluginBlobs,
} from './blobs.ts'
export {
  CHAT_PHOTO_FIELD,
  CHAT_PHOTO_NOTES,
  ChatPhoto,
  MAX_CHAT_PHOTO_CAPTION,
  type ChatPhotoNote,
} from './chat-photo.ts'
export {
  COMMAND_NAME,
  DEFAULT_COMMAND_TIMEOUT_MS,
  defineCommand,
  MAX_BUTTON_DATA_BYTES,
  type CommandButton,
  type CommandDef,
  type CommandPhoto,
  type CommandReply,
  type IncomingPhoto,
  type PhotoClaim,
} from './command.ts'
export type { ActionContext, JobContext, PluginContext, PluginDb, PluginLogger } from './context.ts'
export {
  checkPayload,
  defineEvent,
  EventId,
  isNamedEvent,
  namedEventProblems,
  PayloadError,
  WIDGET_EVENT_NAME,
  type EventContract,
  type PayloadCheck,
} from './event.ts'
export { exportPathSegments, type ExportResult, type PluginExports } from './exports.ts'
export { DEFAULT_JOB_TIMEOUT_MS, defineJob, type JobDef } from './job.ts'
export {
  MAX_LOOPBACK_WAIT_MS,
  type LoopbackRequest,
  type LoopbackResult,
  type PluginLoopback,
} from './loopback.ts'
export {
  DEFAULT_LISTENER_TIMEOUT_MS,
  defineListener,
  listenerTimeoutProblem,
  MAX_LISTENER_TIMEOUT_MS,
  type ListenerContext,
  type ListenerDef,
  type ListenerEvent,
} from './listener.ts'
export {
  defineManifest,
  listensProblems,
  SDK_API_VERSION,
  usesProblems,
  type PluginManifest,
} from './manifest.ts'
export {
  defaultMay,
  defineMaster,
  describedAs,
  MASTER_HOOK_TIMEOUT_MS,
  masterProblems,
  MAX_DAILY_LINE_CHARS,
  MAX_MASTER_ITEMS,
  MAX_MASTER_TEXT_CHARS,
  MAY_LEVELS,
  wantKind,
  type MasterCheckIn,
  type May,
  type PortalMaster,
} from './master.ts'
export {
  assertQualifiedName,
  MAX_NAME_LENGTH,
  ownerOf,
  PLUGIN_ID,
  QUALIFIED_NAME,
} from './names.ts'
export { definePlugin, type PluginDef, type PortalKnows, type PortalTerms } from './plugin.ts'
export {
  canonicalTimeZone,
  ExportFolders,
  OwnerLocation,
  OwnerProfile,
  OwnerProfilePatch,
  Units,
  type OwnerInfo,
} from './profile.ts'
export { SECRET_NAME, type PluginSecrets } from './secrets.ts'
export type {
  PluginProposals,
  ProposalInput,
  ProposalKind as PortalProposalKind,
  ProposalReceipt,
} from './proposals.ts'
export {
  cleanStatus,
  describeStatus,
  failing,
  MAX_STATUS_TEXT_CHARS,
  needsSetup,
  NOT_SET_UP,
  NotSetUpError,
  PORTAL_STATES,
  READY,
  STATUS_TIMEOUT_MS,
  type PortalStateName,
  type PortalStatus,
  type PortalStatusHook,
} from './status.ts'
