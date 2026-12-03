-- Dynamic cloud instances, server groups and template enrollment keys.
-- Additive: existing servers, credentials, sessions and statistics are kept unchanged;
-- the unique server name moves to active_name (backfilled before the old index is dropped).

-- AlterTable
ALTER TABLE `servers` ADD COLUMN `active_name` VARCHAR(64) NULL,
    ADD COLUMN `cloud_provider` VARCHAR(16) NULL,
    ADD COLUMN `dynamic` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `group_id` VARCHAR(32) NULL,
    ADD COLUMN `instance_id` VARCHAR(64) NULL,
    ADD COLUMN `lifecycle` VARCHAR(16) NULL,
    ADD COLUMN `process_id` CHAR(36) NULL,
    ADD COLUMN `region_threading` BOOLEAN NULL,
    ADD COLUMN `replaced_by_id` VARCHAR(32) NULL,
    ADD COLUMN `software` VARCHAR(16) NULL,
    ADD COLUMN `software_version` VARCHAR(128) NULL,
    ADD COLUMN `started_at` DATETIME(3) NULL,
    ADD COLUMN `stopped_at` DATETIME(3) NULL,
    ADD COLUMN `template_name` VARCHAR(128) NULL;

-- AlterTable
ALTER TABLE `server_credentials` ADD COLUMN `expires_at` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `server_groups` (
    `id` VARCHAR(32) NOT NULL,
    `name` VARCHAR(64) NOT NULL,
    `description` VARCHAR(255) NULL,
    `server_type` ENUM('VELOCITY', 'PAPER') NOT NULL DEFAULT 'PAPER',
    `provider` VARCHAR(16) NOT NULL DEFAULT 'GENERIC',
    `template_name` VARCHAR(128) NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `max_instances` INTEGER NOT NULL DEFAULT 20,
    `inventory_policy` VARCHAR(16) NOT NULL DEFAULT 'EDIT',
    `statistics_scope` VARCHAR(16) NOT NULL DEFAULT 'INSTANCE',
    `heartbeat_interval_seconds` INTEGER NOT NULL DEFAULT 15,
    `offline_timeout_seconds` INTEGER NOT NULL DEFAULT 90,
    `credential_ttl_minutes` INTEGER NOT NULL DEFAULT 60,
    `retention_days` INTEGER NOT NULL DEFAULT 14,
    `allowed_networks` VARCHAR(512) NULL,
    `debug` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `server_groups_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cloud_enrollment_keys` (
    `id` VARCHAR(32) NOT NULL,
    `group_id` VARCHAR(32) NOT NULL,
    `key_id` VARCHAR(64) NOT NULL,
    `secret_hash` CHAR(64) NOT NULL,
    `label` VARCHAR(64) NULL,
    `created_by_user_id` VARCHAR(32) NULL,
    `expires_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `last_used_at` DATETIME(3) NULL,
    `registrations` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `cloud_enrollment_keys_key_id_key`(`key_id`),
    INDEX `cloud_enrollment_keys_group_id_idx`(`group_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `server_instance_events` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `group_id` VARCHAR(32) NULL,
    `server_id` VARCHAR(32) NULL,
    `instance_name` VARCHAR(64) NULL,
    `instance_id` VARCHAR(64) NULL,
    `type` VARCHAR(16) NOT NULL,
    `message` VARCHAR(255) NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `server_instance_events_group_id_at_idx`(`group_id`, `at`),
    INDEX `server_instance_events_server_id_at_idx`(`server_id`, `at`),
    INDEX `server_instance_events_at_idx`(`at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Every existing server keeps its name as active name (static servers are always addressable by name).
UPDATE `servers` SET `active_name` = `name`;

-- CreateIndex
CREATE UNIQUE INDEX `servers_active_name_key` ON `servers`(`active_name`);

-- CreateIndex
CREATE INDEX `servers_name_idx` ON `servers`(`name`);

-- Names stay unique among live servers through active_name; ended dynamic instances keep their name for history.
DROP INDEX `servers_name_key` ON `servers`;

-- CreateIndex
CREATE INDEX `servers_group_id_lifecycle_idx` ON `servers`(`group_id`, `lifecycle`);

-- CreateIndex
CREATE INDEX `servers_dynamic_lifecycle_stopped_at_idx` ON `servers`(`dynamic`, `lifecycle`, `stopped_at`);

-- CreateIndex
CREATE INDEX `servers_instance_id_idx` ON `servers`(`instance_id`);

-- AddForeignKey
ALTER TABLE `servers` ADD CONSTRAINT `servers_group_id_fkey` FOREIGN KEY (`group_id`) REFERENCES `server_groups`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cloud_enrollment_keys` ADD CONSTRAINT `cloud_enrollment_keys_group_id_fkey` FOREIGN KEY (`group_id`) REFERENCES `server_groups`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cloud_enrollment_keys` ADD CONSTRAINT `cloud_enrollment_keys_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `dashboard_users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `server_instance_events` ADD CONSTRAINT `server_instance_events_group_id_fkey` FOREIGN KEY (`group_id`) REFERENCES `server_groups`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `server_instance_events` ADD CONSTRAINT `server_instance_events_server_id_fkey` FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

