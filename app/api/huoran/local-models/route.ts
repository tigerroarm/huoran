/** Manual local-model discovery (Ollama/LM Studio on loopback only). */
import { localModelsGet } from "@/src/server";

export const dynamic = "force-dynamic";
export const GET = localModelsGet;
