import { AiRequest } from "./ai-request.interface";
import { AiResponse } from "./ai-response.interface";

export interface AiProvider{
    generateText(request: AiRequest): Promise<AiResponse>
}