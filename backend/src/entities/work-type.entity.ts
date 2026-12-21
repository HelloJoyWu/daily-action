import {
  Column,
  CreateDateColumn,
  Entity,
  OneToMany,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Work } from './work.entity';

/**
 * REQ-001 工作種類。
 * 名稱唯一性：資料庫使用 utf8mb4_unicode_ci（不分大小寫），因此 "ECN" 與 "ecn" 視為重複。
 * 【待 SA 確認】唯一性是否不分大小寫、是否去除前後空白後比較。
 */
@Entity({ name: 'work_type' })
export class WorkType {
  @PrimaryColumn({ type: 'char', length: 36 })
  id!: string;

  @Column({ type: 'varchar', length: 50 })
  name!: string;

  /** #RRGGBB */
  @Column({ type: 'char', length: 7 })
  color!: string;

  @CreateDateColumn({ name: 'created_at', type: 'datetime', precision: 3 })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime', precision: 3 })
  updatedAt!: Date;

  @OneToMany(() => Work, (work) => work.workType)
  works?: Work[];
}
