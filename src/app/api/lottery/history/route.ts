import { NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get('limit') || '10', 10);
    
    const client = getSupabaseClient();
    
    // 查询已完成的彩票期号，按期号倒序
    const { data: rounds, error } = await client
      .from('lottery_rounds')
      .select(`
        id,
        round_number,
        winning_numbers,
        status,
        start_time,
        end_time,
        draw_time,
        lottery_bets(
          user_id,
          numbers,
          bet_amount,
          prize_level,
          prize_amount,
          users(nickname)
        )
      `)
      .eq('status', 'finished')
      .order('round_number', { ascending: false })
      .limit(limit);

    if (error) {
      console.error('查询历史记录失败:', error);
      return NextResponse.json({ error: '查询失败' }, { status: 500 });
    }

    // 格式化返回数据
    const history = rounds?.map(round => ({
      round_number: round.round_number,
      winning_numbers: round.winning_numbers ? round.winning_numbers.split(',').map(Number) : [],
      draw_time: round.draw_time,
      winners: (round.lottery_bets as any[])
        .filter(bet => bet.prize_level && bet.prize_level > 0)
        .map(bet => ({
          nickname: (bet.users as any)?.nickname || 'Unknown',
          numbers: bet.numbers.split(',').map(Number),
          prize_level: bet.prize_level,
          prize_amount: bet.prize_amount
        }))
    })) || [];

    return NextResponse.json({ success: true, history });
  } catch (error) {
    console.error('获取历史记录失败:', error);
    return NextResponse.json({ error: '服务器错误' }, { status: 500 });
  }
}
