import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * M0 初始 Schema（V1.1 草案）。
 * 標示【待 SA 確認】的約束若規格最終不同，會以新的 migration 調整，不修改本檔。
 */
export class InitialSchema1761200000000 implements MigrationInterface {
  name = 'InitialSchema1761200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE work_type (
        id          CHAR(36)     NOT NULL,
        name        VARCHAR(50)  NOT NULL,
        color       CHAR(7)      NOT NULL,
        created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        UNIQUE KEY uq_work_type_name (name),
        CONSTRAINT ck_work_type_name_not_blank CHECK (CHAR_LENGTH(TRIM(name)) > 0),
        CONSTRAINT ck_work_type_color CHECK (color REGEXP '^#[0-9A-Fa-f]{6}$')
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await q.query(`
      CREATE TABLE work (
        id                       CHAR(36)          NOT NULL,
        work_type_id             CHAR(36)          NOT NULL,
        title                    VARCHAR(200)      NOT NULL,
        start_date               DATE              NULL,
        estimated_duration_days  SMALLINT UNSIGNED NOT NULL,
        status                   ENUM('IN_PROGRESS','COMPLETED') NOT NULL DEFAULT 'IN_PROGRESS',
        completed_at             DATETIME(3)       NULL,
        created_at               DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at               DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        deleted_at               DATETIME(3)       NULL,
        version                  INT UNSIGNED      NOT NULL,
        PRIMARY KEY (id),
        KEY ix_work_status_deleted (status, deleted_at),
        KEY ix_work_work_type (work_type_id),
        CONSTRAINT fk_work_work_type FOREIGN KEY (work_type_id)
          REFERENCES work_type (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        CONSTRAINT ck_work_title_not_blank CHECK (CHAR_LENGTH(TRIM(title)) > 0),
        CONSTRAINT ck_work_estimated_days CHECK (estimated_duration_days >= 1)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await q.query(`
      CREATE TABLE work_output_mode (
        work_id  CHAR(36)              NOT NULL,
        mode     ENUM('ADD','UPDATE')  NOT NULL,
        PRIMARY KEY (work_id, mode),
        CONSTRAINT fk_work_output_mode_work FOREIGN KEY (work_id)
          REFERENCES work (id) ON DELETE CASCADE ON UPDATE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await q.query(`
      CREATE TABLE holiday_calendar_version (
        id                CHAR(36)          NOT NULL,
        year              SMALLINT UNSIGNED NOT NULL,
        source_name       VARCHAR(200)      NOT NULL,
        source_url        VARCHAR(500)      NULL,
        source_file_name  VARCHAR(255)      NOT NULL,
        fetched_at        DATETIME(3)       NOT NULL,
        checksum_sha256   CHAR(64)          NOT NULL,
        day_count         SMALLINT UNSIGNED NOT NULL,
        coverage_start    DATE              NOT NULL,
        coverage_end      DATE              NOT NULL,
        is_complete       TINYINT(1)        NOT NULL,
        is_active         TINYINT(1)        NOT NULL DEFAULT 0,
        imported_at       DATETIME(3)       NOT NULL,
        active_year       SMALLINT UNSIGNED AS (CASE WHEN is_active = 1 THEN year ELSE NULL END) PERSISTENT,
        PRIMARY KEY (id),
        UNIQUE KEY uq_holiday_version_year_checksum (year, checksum_sha256),
        UNIQUE KEY uq_holiday_version_active_year (active_year),
        CONSTRAINT ck_holiday_version_active_complete CHECK (is_active = 0 OR is_complete = 1),
        CONSTRAINT ck_holiday_version_coverage CHECK (coverage_start <= coverage_end)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await q.query(`
      CREATE TABLE holiday_calendar_day (
        version_id  CHAR(36)      NOT NULL,
        date        DATE          NOT NULL,
        is_holiday  TINYINT(1)    NOT NULL,
        note        VARCHAR(100)  NOT NULL DEFAULT '',
        PRIMARY KEY (version_id, date),
        KEY ix_holiday_day_date (date),
        CONSTRAINT fk_holiday_day_version FOREIGN KEY (version_id)
          REFERENCES holiday_calendar_version (id) ON DELETE CASCADE ON UPDATE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await q.query(`
      CREATE TABLE planned_date (
        id                    CHAR(36)     NOT NULL,
        work_id               CHAR(36)     NOT NULL,
        date                  DATE         NOT NULL,
        state                 ENUM('ACTIVE','CANCELLED') NOT NULL DEFAULT 'ACTIVE',
        source                ENUM('AUTO','MANUAL') NOT NULL,
        holiday_override      TINYINT(1)   NOT NULL DEFAULT 0,
        unverified_confirmed  TINYINT(1)   NOT NULL DEFAULT 0,
        calendar_version_id   CHAR(36)     NULL,
        cancel_reason         ENUM('WORK_COMPLETED','USER_REMOVED') NULL,
        cancelled_at          DATETIME(3)  NULL,
        active_date           DATE AS (CASE WHEN state = 'ACTIVE' THEN date ELSE NULL END) PERSISTENT,
        created_at            DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at            DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        UNIQUE KEY uq_planned_date_work_active_date (work_id, active_date),
        KEY ix_planned_date_date_state (date, state),
        KEY ix_planned_date_work_state (work_id, state),
        CONSTRAINT fk_planned_date_work FOREIGN KEY (work_id)
          REFERENCES work (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        CONSTRAINT fk_planned_date_calendar_version FOREIGN KEY (calendar_version_id)
          REFERENCES holiday_calendar_version (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        CONSTRAINT ck_planned_date_cancel_consistency CHECK (
          (state = 'ACTIVE' AND cancel_reason IS NULL AND cancelled_at IS NULL)
          OR (state = 'CANCELLED' AND cancel_reason IS NOT NULL AND cancelled_at IS NOT NULL)
        ),
        CONSTRAINT ck_planned_date_auto_verified CHECK (
          source = 'MANUAL' OR (calendar_version_id IS NOT NULL AND holiday_override = 0 AND unverified_confirmed = 0)
        )
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await q.query(`
      CREATE TABLE daily_record (
        id             CHAR(36)      NOT NULL,
        work_id        CHAR(36)      NOT NULL,
        date           DATE          NOT NULL,
        duration_hour  DECIMAL(4,2)  NOT NULL,
        content        TEXT          NOT NULL,
        created_at     DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at     DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        KEY ix_daily_record_date (date),
        KEY ix_daily_record_work_date (work_id, date),
        CONSTRAINT fk_daily_record_work FOREIGN KEY (work_id)
          REFERENCES work (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        CONSTRAINT ck_daily_record_hour CHECK (duration_hour > 0 AND duration_hour <= 24)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE daily_record`);
    await q.query(`DROP TABLE planned_date`);
    await q.query(`DROP TABLE holiday_calendar_day`);
    await q.query(`DROP TABLE holiday_calendar_version`);
    await q.query(`DROP TABLE work_output_mode`);
    await q.query(`DROP TABLE work`);
    await q.query(`DROP TABLE work_type`);
  }
}
