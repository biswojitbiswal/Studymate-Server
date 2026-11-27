import { Module } from "@nestjs/common";
import { GeminiProvider } from "./gemini.provider";
import { GeminiMapper } from "./gemini.mapper";

@Module({
    providers: [GeminiProvider, GeminiMapper],
    exports: [GeminiProvider]
})
export class GeminiModule{}