/** Public model-service discovery, transport, capability mapping and Auth-ready page. */

export { buildModelServiceInventory } from "./capability-inventory";
export { diagnoseEmbedding, embeddingModelRef, loadModelServices, parseEmbeddingReceipt } from "./client";
export type { EmbeddingReceipt, ModelServiceSourceRead, ModelServicesDiscovery } from "./client";
export { ModelServicesPage } from "./ModelServicesPage";
export type { ModelServicesPageProps } from "./ModelServicesPage";
export { createFetchModelServicesTransport, ModelServicesError } from "./transport";
export type { ModelServicesFetch, ModelServicesFetchInit, ModelServicesFetchLike, ModelServicesTransport } from "./transport";
export type {
  ModelOperation,
  ModelOperationContract,
  ModelOperationReason,
  ModelOperationStatus,
  ModelRegistryProjection,
  ModelServiceCapability,
  ModelServiceEvidence,
  ModelServiceFeatures,
  ModelServiceInventory,
  ModelServiceInventoryInput,
  ModelServiceOrigin,
  ModelServiceProblem,
  ModelServiceProblemCode,
  ModelServiceRow,
  ModelServiceSource,
  ModelServiceSourceState,
  UmrsModelScope,
  UmrsModelStatus,
  UmrsModelType,
} from "./types";
