import Link from 'next/link'

export default function NotFound() {
  return (
    <div className='flex flex-col items-center justify-center gap-3 text-center plb-16'>
      <i className='tabler-map-off text-[48px] text-textDisabled' aria-hidden />
      <h1 className='text-2xl font-medium'>ไม่พบหน้าที่ต้องการ</h1>
      <p className='text-textSecondary'>ลิงก์อาจไม่ถูกต้อง หรือหน้านี้ถูกย้ายแล้ว</p>
      <Link href='/' className='text-primary font-medium'>
        กลับไปหน้าภาพรวม
      </Link>
    </div>
  )
}
