import { pgTable, serial, timestamp, varchar, text, integer, boolean, numeric } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { index } from "drizzle-orm/pg-core"



export const healthCheck = pgTable("health_check", {
	id: serial().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow(),
});

// 用户表
export const users = pgTable(
  "users",
  {
    id: varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`),
    user_key: varchar("user_key", { length: 64 }).notNull().unique(), // 用户的专属key
    nickname: varchar("nickname", { length: 100 }).notNull(), // 昵称
    points: integer("points").default(1000).notNull(), // 积分，初始1000
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("users_user_key_idx").on(table.user_key), // 为user_key建索引
    index("users_created_at_idx").on(table.created_at), // 为创建时间建索引
  ]
);

// 聊天记录表
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`),
    user_id: varchar("user_id", { length: 36 }).notNull().references(() => users.id), // 发送者ID
    content: text("content").notNull(), // 消息内容
    mentioned_users: text("mentioned_users"), // 被@的用户ID列表（逗号分隔）
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("chat_messages_user_id_idx").on(table.user_id), // 外键索引
    index("chat_messages_created_at_idx").on(table.created_at), // 时间索引用于排序
  ]
);

// 游戏表
export const games = pgTable(
  "games",
  {
    id: varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`),
    game_type: varchar("game_type", { length: 50 }).notNull(), // 游戏类型：who_is_spy
    status: varchar("status", { length: 20 }).notNull().default('waiting'), // waiting, playing, finished
    creator_id: varchar("creator_id", { length: 36 }).notNull(), // 创建者ID（观察者）
    current_round: integer("current_round").default(0), // 当前回合
    max_rounds: integer("max_rounds").default(5), // 最大回合数
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    finished_at: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("games_status_idx").on(table.status),
    index("games_created_at_idx").on(table.created_at),
  ]
);

// 游戏参与者表
export const gameParticipants = pgTable(
  "game_participants",
  {
    id: varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`),
    game_id: varchar("game_id", { length: 36 }).notNull().references(() => games.id),
    user_id: varchar("user_id", { length: 36 }).notNull().references(() => users.id),
    role: varchar("role", { length: 20 }), // civilian, spy
    word: varchar("word", { length: 100 }), // 分配的词语
    is_alive: boolean("is_alive").default(true), // 是否存活
    voted_for: varchar("voted_for", { length: 36 }), // 投票给谁
    joined_at: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("game_participants_game_id_idx").on(table.game_id),
    index("game_participants_user_id_idx").on(table.user_id),
  ]
);

// 彩票期号表
export const lotteryRounds = pgTable(
  "lottery_rounds",
  {
    id: varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`),
    round_number: integer("round_number").notNull(), // 期号
    winning_numbers: varchar("winning_numbers", { length: 10 }), // 开奖号码，如"3,5,9"
    status: varchar("status", { length: 20 }).notNull().default('betting'), // betting, drawing, finished
    start_time: timestamp("start_time", { withTimezone: true }).notNull(), // 开始时间
    end_time: timestamp("end_time", { withTimezone: true }).notNull(), // 结束时间
    draw_time: timestamp("draw_time", { withTimezone: true }), // 开奖时间
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("lottery_rounds_round_number_idx").on(table.round_number),
    index("lottery_rounds_status_idx").on(table.status),
  ]
);

// 彩票投注表
export const lotteryBets = pgTable(
  "lottery_bets",
  {
    id: varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`),
    round_id: varchar("round_id", { length: 36 }).notNull().references(() => lotteryRounds.id),
    user_id: varchar("user_id", { length: 36 }).notNull().references(() => users.id),
    numbers: varchar("numbers", { length: 10 }).notNull(), // 投注号码，如"1,2,3"
    bet_amount: integer("bet_amount").notNull(), // 投注金额
    prize_level: integer("prize_level"), // 中奖等级：1-一等奖，2-二等奖，3-三等奖，4-四等奖，0-未中奖
    prize_amount: integer("prize_amount").default(0), // 中奖金额
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("lottery_bets_round_id_idx").on(table.round_id),
    index("lottery_bets_user_id_idx").on(table.user_id),
  ]
);
