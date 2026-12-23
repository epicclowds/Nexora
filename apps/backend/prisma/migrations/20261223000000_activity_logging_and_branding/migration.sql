-- Chat and command logging (off until enabled in Settings -> Monitoring), branding images and personal dashboard layouts.
-- Additive: only new tables; existing data is not touched.

-- CreateTable
CREATE TABLE `chat_logs` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `event_id` CHAR(36) NOT NULL,
    `player_uuid` CHAR(36) NULL,
    `username` VARCHAR(32) NULL,
    `message` VARCHAR(1000) NOT NULL,
    `original_message` VARCHAR(1000) NULL,
    `status` VARCHAR(16) NOT NULL,
    `channel` VARCHAR(64) NULL,
    `scope` VARCHAR(16) NULL,
    `source` VARCHAR(64) NOT NULL DEFAULT 'MINECRAFT',
    `server_id` VARCHAR(32) NULL,
    `server_name` VARCHAR(64) NOT NULL,
    `group_id` VARCHAR(32) NULL,
    `group_name` VARCHAR(64) NULL,
    `instance_id` VARCHAR(64) NULL,
    `at` DATETIME(3) NOT NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `chat_logs_event_id_key`(`event_id`),
    INDEX `chat_logs_at_idx`(`at`),
    INDEX `chat_logs_player_uuid_at_idx`(`player_uuid`, `at`),
    INDEX `chat_logs_username_at_idx`(`username`, `at`),
    INDEX `chat_logs_server_name_at_idx`(`server_name`, `at`),
    INDEX `chat_logs_group_id_at_idx`(`group_id`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `command_logs` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `event_id` CHAR(36) NOT NULL,
    `executor_uuid` CHAR(36) NULL,
    `executor_name` VARCHAR(64) NULL,
    `executor_type` VARCHAR(16) NOT NULL,
    `command_name` VARCHAR(64) NOT NULL,
    `arguments` VARCHAR(512) NULL,
    `redacted` BOOLEAN NOT NULL DEFAULT false,
    `source` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `server_id` VARCHAR(32) NULL,
    `server_name` VARCHAR(64) NOT NULL,
    `group_id` VARCHAR(32) NULL,
    `group_name` VARCHAR(64) NULL,
    `instance_id` VARCHAR(64) NULL,
    `at` DATETIME(3) NOT NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `command_logs_event_id_key`(`event_id`),
    INDEX `command_logs_at_idx`(`at`),
    INDEX `command_logs_executor_uuid_at_idx`(`executor_uuid`, `at`),
    INDEX `command_logs_executor_name_at_idx`(`executor_name`, `at`),
    INDEX `command_logs_command_name_at_idx`(`command_name`, `at`),
    INDEX `command_logs_server_name_at_idx`(`server_name`, `at`),
    INDEX `command_logs_group_id_at_idx`(`group_id`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `branding_assets` (
    `kind` VARCHAR(32) NOT NULL,
    `data` MEDIUMBLOB NOT NULL,
    `mime_type` VARCHAR(32) NOT NULL,
    `hash` VARCHAR(16) NOT NULL,
    `updated_by_user_id` VARCHAR(32) NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`kind`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `dashboard_layout_preferences` (
    `user_id` VARCHAR(32) NOT NULL,
    `layout` JSON NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `dashboard_layout_preferences` ADD CONSTRAINT `dashboard_layout_preferences_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `dashboard_users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

