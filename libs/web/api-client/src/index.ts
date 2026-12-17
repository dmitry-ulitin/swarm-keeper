// Types generated from apps/api/openapi.json (`pnpm api-client:build`); never edit schema.ts by hand.
import type { components } from './schema';

export type { components, operations, paths } from './schema';

type Schemas = components['schemas'];

export type ApiError = Schemas['ApiError'];
export type AssetDetails = Schemas['AssetDetails'];
export type AssetNeighbors = Schemas['AssetNeighbors'];
export type TimelineItem = Schemas['TimelineItem'];
export type TimelinePage = Schemas['TimelinePage'];
export type TimelineMonth = Schemas['TimelineMonth'];
export type TimelineSummary = Schemas['TimelineSummary'];
export type UploadInitRequest = Schemas['UploadInitRequest'];
export type UploadInitExists = Schemas['UploadInitExists'];
export type UploadInitStarted = Schemas['UploadInitStarted'];
export type UploadInitResult = UploadInitExists | UploadInitStarted;
export type PartUrl = Schemas['PartUrl'];
export type UploadPartsResult = Schemas['UploadPartsResult'];
export type UploadStatus = Schemas['UploadStatus'];
export type IdsInput = Schemas['IdsInput'];
export type DeleteResult = Schemas['DeleteResult'];
export type RestoreResult = Schemas['RestoreResult'];
export type VisibilityInput = Schemas['VisibilityInput'];
export type VisibilityResult = Schemas['VisibilityResult'];
export type MemberRoleInput = Schemas['MemberRoleInput'];
export type MemberRoleResult = Schemas['MemberRoleResult'];
export type MemberRemoved = Schemas['MemberRemoved'];
export type LeaveResult = Schemas['LeaveResult'];
export type LeavePreview = Schemas['LeavePreview'];
export type Preferences = Schemas['Preferences'];
export type PreferencesInput = Schemas['PreferencesInput'];
export type ProfileInput = Schemas['ProfileInput'];
export type Profile = Schemas['Profile'];
export type FamilyMember = Schemas['FamilyMember'];
export type FamilyNameInput = Schemas['FamilyNameInput'];
export type FamilyName = Schemas['FamilyName'];
export type TrashItem = Schemas['TrashItem'];
export type TrashPage = Schemas['TrashPage'];
export type PurgeResult = Schemas['PurgeResult'];
export type EmptyResult = Schemas['EmptyResult'];
export type Album = Schemas['Album'];
export type AlbumList = Schemas['AlbumList'];
export type AlbumInput = Schemas['AlbumInput'];
export type AlbumPatch = Schemas['AlbumPatch'];
