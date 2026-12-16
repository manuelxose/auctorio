-- Prompt surfaces of the social engine. On their own: PostgreSQL cannot use a new enum value in the transaction that adds it.
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_topic_discovery';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_editorial_planning';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_content_selection';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_intent_selection';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_post';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_adaptation';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_thread';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_carousel';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_image';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_cta';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_quality_review';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_repair';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_scheduling';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_performance_analysis';
ALTER TYPE "StudioPromptSurface" ADD VALUE 'social_strategy_optimization';
