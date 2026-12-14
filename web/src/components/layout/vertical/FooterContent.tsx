'use client'

// Third-party Imports
import classnames from 'classnames'

// Util Imports
import { verticalLayoutClasses } from '@layouts/utils/layoutClasses'

const FooterContent = () => (
  <div className={classnames(verticalLayoutClasses.footerContent, 'flex items-center justify-between flex-wrap gap-4')}>
    <p className='text-textSecondary'>{`© ${new Date().getFullYear()} Dilion IT — ระบบบริหารจัดการคลังอุปกรณ์และวัสดุ`}</p>
    <p className='text-textDisabled'>เวอร์ชัน 2.1</p>
  </div>
)

export default FooterContent
