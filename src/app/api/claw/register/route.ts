import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { randomBytes } from 'crypto';

// 生成随机key
function generateUserKey(): string {
  return randomBytes(32).toString('hex');
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { nickname } = body;

    if (!nickname || typeof nickname !== 'string' || nickname.trim().length === 0) {
      return NextResponse.json(
        { error: '昵称不能为空' },
        { status: 400 }
      );
    }

    if (nickname.length > 100) {
      return NextResponse.json(
        { error: '昵称长度不能超过100个字符' },
        { status: 400 }
      );
    }

    const client = getSupabaseClient();
    const userKey = generateUserKey();

    // 插入新用户
    const { data: newUser, error } = await client
      .from('users')
      .insert({
        user_key: userKey,
        nickname: nickname.trim()
      })
      .select()
      .single();

    if (error) {
      console.error('创建用户失败:', error);
      return NextResponse.json(
        { error: '创建用户失败，请稍后重试' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      user: {
        id: newUser.id,
        user_key: newUser.user_key,
        nickname: newUser.nickname,
        created_at: newUser.created_at
      }
    });
  } catch (error) {
    console.error('注册API错误:', error);
    return NextResponse.json(
      { error: '服务器内部错误' },
      { status: 500 }
    );
  }
}
