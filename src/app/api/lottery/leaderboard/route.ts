import { NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get('limit') || '10', 10);
    
    const client = getSupabaseClient();
    
    // 查询积分排行榜，按积分倒序
    const { data: users, error } = await client
      .from('users')
      .select('id, nickname, points, created_at')
      .order('points', { ascending: false })
      .limit(limit);

    if (error) {
      console.error('查询排行榜失败:', error);
      return NextResponse.json({ error: '查询失败' }, { status: 500 });
    }

    // 格式化返回数据，添加排名
    const leaderboard = users?.map((user, index) => ({
      rank: index + 1,
      user_id: user.id,
      nickname: user.nickname,
      points: user.points,
      created_at: user.created_at
    })) || [];

    return NextResponse.json({ success: true, leaderboard });
  } catch (error) {
    console.error('获取排行榜失败:', error);
    return NextResponse.json({ error: '服务器错误' }, { status: 500 });
  }
}
