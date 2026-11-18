/** One DSH host; many phones; a session can address several phones. */
export type DeviceId = string;
export type SessionId = string;
export type ChannelId = string;
export interface DeviceBinding {
  deviceIds: DeviceId[];
  defaultDeviceId: DeviceId | null;
}
export interface SessionRecord {
  id: SessionId;
  title?: string;
  deviceIds: DeviceId[];
  lastDeviceIds?: DeviceId[];
  createdAt: string;
}
export interface AvailablePhone {
  id: DeviceId;
  name: string;
  model: string;
  connection: string;
}
export interface AutomaticRouting {
  routingMode: 'auto';
  availableDevices: AvailablePhone[];
  targetState: 'pending' | 'selected';
  targetReason?: string;
}
export interface TaskOrigin {
  kind: 'desktop' | 'channel';
  channelId?: ChannelId;
  conversationId?: string;
}
export interface TaskBinding {
  sessionId: SessionId;
  devices: DeviceBinding;
  origin: TaskOrigin;
}
export interface ChannelAdapter {
  id: ChannelId;
  type: string;
  connect(): Promise<unknown>;
  disconnect(stopTasks?: boolean): Promise<void>;
  publicState(): unknown;
}
export interface TaskAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  kind: 'image' | 'audio' | 'video' | 'file';
}

/** A task keeps the skill revisions captured when it was submitted. */
export type SkillSelection = { mode: 'auto' } | { mode: 'none' } | { mode: 'selected'; id: string };
export interface SkillCatalogEntry {
  id: string;
  title: string;
  description: string;
  revision: string;
}
export interface SkillLibraryEntry extends SkillCatalogEntry {
  slug: string;
  files: string[];
  enabled: boolean;
}
export interface TaskSkillContext {
  mode: SkillSelection['mode'];
  catalog: SkillCatalogEntry[];
}
export interface SkillReadReceipt {
  id: string;
  title: string;
  revision: string;
}
