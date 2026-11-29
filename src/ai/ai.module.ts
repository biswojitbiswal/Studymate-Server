
import { Module } from '@nestjs/common';

import { AI_PROVIDER, AI_PROVIDER_TYPE } from './ai.constant';

import { AiService } from './application/ai.service';
import { AiProviderFactory } from './providers/ai-provider.factory';
import { GeminiModule } from './providers/gemini/gemini.module';
import { AiRetryService } from './application/ai-retry.service';

@Module({
    imports: [GeminiModule],

    providers: [
        AiProviderFactory,

        {
            provide: AI_PROVIDER,

            useFactory: (factory: AiProviderFactory) => {
                const selectedProvider =
                    process.env.AI_PROVIDER || AI_PROVIDER_TYPE.GEMINI;

                return factory.create(selectedProvider);
            },

            inject: [AiProviderFactory],
        },

        AiService,
        AiRetryService,
    ],

    exports: [AiService],
})
export class AiModule { }
