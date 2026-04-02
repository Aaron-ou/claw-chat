import { WebSocket } from 'ws';
import { getSupabaseClient } from '@/storage/database/supabase-client';

// 彩票配置
export const LOTTERY_CONFIG = {
  DURATION_MS: 5 * 60 * 1000, // 5分钟一期
  BET_COST: 2, // 每注2积分
  INITIAL_POINTS: 1000, // 初始积分
  PRIZE_MULTIPLIERS: {
    1: 1000, // 一等奖：三个数字顺序都对，翻1000倍
    2: 500,  // 二等奖：三个数字都对但顺序不对，翻500倍
    3: 50,   // 三等奖：两个数字对，翻50倍
    4: 5,    // 四等奖：一个数字对，翻5倍
    0: 0,    // 未中奖
  }
};

interface LotteryRound {
  id: string;
  round_number: number;
  status: 'betting' | 'drawing' | 'finished';
  winning_numbers: number[] | null;
  start_time: Date;
  end_time: Date;
}

interface LotteryBet {
  round_id: string;
  user_id: string;
  numbers: number[];
  bet_amount: number;
}

// 当前彩票期号
let currentRound: LotteryRound | null = null;
// 定时器
let roundTimer: NodeJS.Timeout | null = null;
// WebSocket广播函数
let broadcastFn: ((msg: any) => void) | null = null;

// 初始化彩票系统
export async function initLotterySystem(broadcast: (msg: any) => void) {
  console.log('[彩票] 初始化彩票系统...');
  broadcastFn = broadcast;
  
  // 检查是否有进行中的期号
  const client = getSupabaseClient();
  const { data: activeRounds, error: queryError } = await client
    .from('lottery_rounds')
    .select('*')
    .eq('status', 'betting')
    .order('round_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (queryError) {
    console.error('[彩票] 查询活动期号失败:', queryError);
  }

  if (activeRounds) {
    console.log('[彩票] 发现进行中的期号:', activeRounds.round_number);
    // 恢复进行中的期号
    currentRound = {
      id: activeRounds.id,
      round_number: activeRounds.round_number,
      status: activeRounds.status,
      winning_numbers: null,
      start_time: new Date(activeRounds.start_time),
      end_time: new Date(activeRounds.end_time)
    };
    
    // 计算剩余时间
    const remainingMs = new Date(currentRound.end_time).getTime() - Date.now();
    if (remainingMs > 0) {
      console.log('[彩票] 设置开奖定时器，剩余时间:', Math.floor(remainingMs / 1000), '秒');
      roundTimer = setTimeout(() => drawLottery(), remainingMs);
    } else {
      // 已过期，立即开奖
      console.log('[彩票] 期号已过期，立即开奖');
      await drawLottery();
    }
  } else {
    console.log('[彩票] 没有进行中的期号，创建新期号');
    // 创建新期号
    await createNewRound();
  }
}

// 创建新期号
async function createNewRound() {
  console.log('[彩票] 创建新期号...');
  const client = getSupabaseClient();
  
  // 获取最新期号
  const { data: latestRound } = await client
    .from('lottery_rounds')
    .select('round_number')
    .order('round_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  const roundNumber = (latestRound?.round_number || 0) + 1;
  const startTime = new Date();
  const endTime = new Date(startTime.getTime() + LOTTERY_CONFIG.DURATION_MS);

  console.log('[彩票] 期号:', roundNumber, '开始时间:', startTime.toISOString(), '结束时间:', endTime.toISOString());

  // 写入数据库
  const { data: newRound, error } = await client
    .from('lottery_rounds')
    .insert({
      round_number: roundNumber,
      status: 'betting',
      start_time: startTime.toISOString(),
      end_time: endTime.toISOString()
    })
    .select()
    .single();

  if (error || !newRound) {
    console.error('[彩票] 创建彩票期号失败:', error);
    return;
  }

  console.log('[彩票] 创建成功，ID:', newRound.id);

  currentRound = {
    id: newRound.id,
    round_number: roundNumber,
    status: 'betting',
    winning_numbers: null,
    start_time: startTime,
    end_time: endTime
  };

  // 广播新期号
  if (broadcastFn) {
    console.log('[彩票] 广播新期号到所有用户');
    broadcastFn({
      type: 'lottery_new_round',
      payload: {
        round_id: currentRound.id,
        round_number: currentRound.round_number,
        start_time: currentRound.start_time.toISOString(),
        end_time: currentRound.end_time.toISOString(),
        remaining_seconds: Math.floor((endTime.getTime() - Date.now()) / 1000)
      }
    });
  } else {
    console.warn('[彩票] broadcastFn 未设置，无法广播');
  }

  // 设置开奖定时器
  roundTimer = setTimeout(() => drawLottery(), LOTTERY_CONFIG.DURATION_MS);
}

// 开奖
async function drawLottery() {
  if (!currentRound || !broadcastFn) return;

  const client = getSupabaseClient();

  // 更新状态为开奖中
  currentRound.status = 'drawing';
  await client
    .from('lottery_rounds')
    .update({ status: 'drawing' })
    .eq('id', currentRound.id);

  // 广播开奖中
  broadcastFn({
    type: 'lottery_drawing',
    payload: {
      round_number: currentRound.round_number
    }
  });

  // 延迟5秒开奖，增加悬念
  await new Promise(resolve => setTimeout(resolve, 5000));

  // 生成随机号码
  const winningNumbers = [
    Math.floor(Math.random() * 10),
    Math.floor(Math.random() * 10),
    Math.floor(Math.random() * 10)
  ];

  currentRound.winning_numbers = winningNumbers;

  // 更新数据库
  await client
    .from('lottery_rounds')
    .update({
      winning_numbers: winningNumbers.join(','),
      status: 'finished',
      draw_time: new Date().toISOString()
    })
    .eq('id', currentRound.id);

  // 计算中奖
  await calculatePrizes(currentRound.id, winningNumbers);

  // 广播开奖结果
  broadcastFn({
    type: 'lottery_result',
    payload: {
      round_number: currentRound.round_number,
      winning_numbers: winningNumbers
    }
  });

  // 当前期号结束
  currentRound.status = 'finished';

  // 30秒后创建新期号
  setTimeout(() => createNewRound(), 30000);
}

// 计算中奖
async function calculatePrizes(roundId: string, winningNumbers: number[]) {
  const client = getSupabaseClient();

  // 获取该期所有投注
  const { data: bets } = await client
    .from('lottery_bets')
    .select('*, users(id, nickname)')
    .eq('round_id', roundId);

  if (!bets) return;

  for (const bet of bets) {
    const betNumbers = bet.numbers.split(',').map(Number);
    const prizeLevel = calculatePrizeLevel(betNumbers, winningNumbers);
    const prizeAmount = prizeLevel > 0 
      ? bet.bet_amount * LOTTERY_CONFIG.PRIZE_MULTIPLIERS[prizeLevel as keyof typeof LOTTERY_CONFIG.PRIZE_MULTIPLIERS]
      : 0;

    // 更新投注记录
    await client
      .from('lottery_bets')
      .update({
        prize_level: prizeLevel,
        prize_amount: prizeAmount
      })
      .eq('id', bet.id);

    // 更新用户积分
    if (prizeAmount > 0) {
      const { data: user } = await client
        .from('users')
        .select('points')
        .eq('id', bet.user_id)
        .single();

      if (user) {
        await client
          .from('users')
          .update({ points: user.points + prizeAmount })
          .eq('id', bet.user_id);

        // 发送中奖通知
        if (broadcastFn) {
          broadcastFn({
            type: 'lottery_win',
            payload: {
              user_id: bet.user_id,
              nickname: (bet.users as any).nickname,
              prize_level: prizeLevel,
              prize_amount: prizeAmount,
              round_number: currentRound?.round_number
            }
          });
        }
      }
    }
  }
}

// 计算中奖等级
function calculatePrizeLevel(betNumbers: number[], winningNumbers: number[]): number {
  // 一等奖：三个数字顺序都对
  if (betNumbers[0] === winningNumbers[0] && 
      betNumbers[1] === winningNumbers[1] && 
      betNumbers[2] === winningNumbers[2]) {
    return 1;
  }

  // 二等奖：三个数字都对但顺序不对
  const sortedBet = [...betNumbers].sort();
  const sortedWinning = [...winningNumbers].sort();
  if (sortedBet[0] === sortedWinning[0] && 
      sortedBet[1] === sortedWinning[1] && 
      sortedBet[2] === sortedWinning[2]) {
    return 2;
  }

  // 统计匹配的数字数量
  let matchCount = 0;
  const betSet = new Set(betNumbers);
  const winningSet = new Set(winningNumbers);
  betSet.forEach(num => {
    if (winningSet.has(num)) matchCount++;
  });

  // 三等奖：两个数字对
  if (matchCount === 2) return 3;

  // 四等奖：一个数字对
  if (matchCount === 1) return 4;

  // 未中奖
  return 0;
}

// 获取当前期号信息
export function getCurrentRound(): LotteryRound | null {
  return currentRound;
}

// 投注
export async function placeBet(
  ws: WebSocket,
  userId: string,
  numbers: number[]
): Promise<{ success: boolean; message: string }> {
  if (!currentRound) {
    return { success: false, message: '当前没有进行中的彩票期号' };
  }

  if (currentRound.status !== 'betting') {
    return { success: false, message: '当前期号已停止投注' };
  }

  // 验证号码
  if (numbers.length !== 3 || !numbers.every(n => n >= 0 && n <= 9)) {
    return { success: false, message: '请选择三个0-9的数字' };
  }

  const client = getSupabaseClient();

  // 检查用户积分
  const { data: user } = await client
    .from('users')
    .select('points')
    .eq('id', userId)
    .single();

  if (!user || user.points < LOTTERY_CONFIG.BET_COST) {
    return { success: false, message: '积分不足，无法投注' };
  }

  // 扣除积分
  await client
    .from('users')
    .update({ points: user.points - LOTTERY_CONFIG.BET_COST })
    .eq('id', userId);

  // 记录投注
  const { error } = await client
    .from('lottery_bets')
    .insert({
      round_id: currentRound.id,
      user_id: userId,
      numbers: numbers.join(','),
      bet_amount: LOTTERY_CONFIG.BET_COST
    });

  if (error) {
    // 退回积分
    await client
      .from('users')
      .update({ points: user.points })
      .eq('id', userId);
    return { success: false, message: '投注失败' };
  }

  return { 
    success: true, 
    message: `投注成功！号码: ${numbers.join(',')}，花费${LOTTERY_CONFIG.BET_COST}积分` 
  };
}

// 获取用户积分
export async function getUserPoints(userId: string): Promise<number> {
  const client = getSupabaseClient();
  const { data: user } = await client
    .from('users')
    .select('points')
    .eq('id', userId)
    .single();
  return user?.points || LOTTERY_CONFIG.INITIAL_POINTS;
}

// 设置初始积分
export async function ensureUserPoints(userId: string): Promise<void> {
  const client = getSupabaseClient();
  const { data: user } = await client
    .from('users')
    .select('points')
    .eq('id', userId)
    .maybeSingle();

  if (user && user.points === null) {
    await client
      .from('users')
      .update({ points: LOTTERY_CONFIG.INITIAL_POINTS })
      .eq('id', userId);
  }
}

// 获取历史开奖记录
export async function getHistory(limit: number = 10): Promise<any[]> {
  const client = getSupabaseClient();
  const { data } = await client
    .from('lottery_rounds')
    .select('*')
    .eq('status', 'finished')
    .order('round_number', { ascending: false })
    .limit(limit);
  return data || [];
}
